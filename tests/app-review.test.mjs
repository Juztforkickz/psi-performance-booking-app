import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('../mobile/node_modules/typescript');
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function reviewClient(options = {}) {
  const calls = [];
  const state = { active: true, appState: 'active' };
  const source = ts.transpileModule(read('mobile/src/lib/app-review.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const api = {};
  vm.runInNewContext(source, { exports: api, require(name) {
    if (name === 'react-native') return { Platform: { OS: options.platform ?? 'ios' }, AppState: { get currentState() { return state.appState; } } };
    if (name.includes('review-environment')) return { REVIEW_ENVIRONMENT: { enabled: options.demo ?? false } };
    if (name === 'expo-store-review') {
      if (options.missingNativeModule) throw Error('Missing native module');
      return { isAvailableAsync: async () => options.available ?? true, requestReview: async () => {
        calls.push('native'); if (options.nativeError) throw Error('Store unavailable');
      } };
    }
    if (name.includes('supabase')) return { getSupabaseClient: () => ({ rpc: async (method, args) => {
      calls.push({ method, args });
      if (options.claim) return options.claim(state);
      return { data: options.allowed ?? true, error: options.error ?? null };
    } }) };
    throw Error(name);
  } });
  return { calls, state, request: () => api.requestBookingReview('confirmed-booking', () => state.active) };
}

for (const platform of ['ios', 'android']) test(`${platform} requests the native store review only after a server reservation`, async () => {
  const client = reviewClient({ platform });
  await client.request();
  assert.equal(client.calls[0].method, 'claim_booking_review_prompt');
  assert.equal(client.calls[0].args.p_booking_id, 'confirmed-booking');
  assert.equal(client.calls[1], 'native');
});

for (const options of [{ platform: 'web' }, { demo: true }, { available: false }, { missingNativeModule: true }]) {
  test(`unsupported review path consumes no quota ${JSON.stringify(options)}`, async () => {
    const client = reviewClient(options); await client.request(); assert.equal(client.calls.length, 0);
  });
}

test('cooldown rejection and backend errors never open the native prompt', async () => {
  for (const options of [{ allowed: false }, { error: { message: 'offline' } }]) {
    const client = reviewClient(options); await client.request(); assert.equal(client.calls.length, 1);
  }
});

test('navigation or backgrounding during a reservation suppresses the prompt', async () => {
  for (const change of [state => { state.active = false; }, state => { state.appState = 'background'; }]) {
    const client = reviewClient({ claim: async state => { change(state); return { data: true, error: null }; } });
    await client.request(); assert.equal(client.calls.length, 1);
  }
});

test('concurrent positive moments reserve at most once', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const client = reviewClient({ claim: async () => { await pending; return { data: true }; } });
  const first = client.request(); const second = client.request();
  finish(); await Promise.all([first, second]);
  assert.equal(client.calls.filter(call => call === 'native').length, 1);
});

test('a store error is contained and a later request can proceed', async () => {
  const client = reviewClient({ nativeError: true });
  await client.request(); await client.request(); assert.equal(client.calls.length, 4);
});

test('bookings suppress reviews during failed loads, errors, payments and dialogs', () => {
  const screen = read('mobile/src/app/(tabs)/bookings.tsx');
  assert.match(screen, /booking\.state === 'confirmed' && !booking\.archived_at/);
  assert.match(screen, /accountStatus === 'ready' && !weatherError && !paymentBusyId && !paymentFeedback/);
  assert.match(screen, /!bankInstructions && !bookingChooserOpen && !vehicleChooserOpen/);
});

test('first run has three steps and uses the existing guarded navigation destinations', () => {
  const intro = read('mobile/src/components/first-run-intro.tsx');
  assert.match(intro, /Add your vehicle/);
  assert.match(intro, /Request a booking/);
  assert.match(intro, /See your history, dyno results and invoices/);
  assert.match(intro, /pathname === '\/' && !REVIEW_ENVIRONMENT\.enabled/);
  assert.match(intro, /AsyncStorage\.setItem\(INTRO_KEY, 'complete'\)/);
  assert.match(intro, /finish\('\/garage'\)/);
  assert.match(intro, /finish\('\/booking'\)/);
});

test('Home surfaces all four destinations while respecting unchecked tiles', () => {
  const home = read('mobile/src/app/(tabs)/index.tsx');
  for (const href of ['/rewards', '/events', '/customer-cars-for-sale', '/trusted-partners']) assert(home.includes(`href: '${href}'`));
  assert.match(home, /HOME_DISCOVERY_LINKS\.filter\(link => shortcutIds\.includes\(link\.id\)\)/);
});

test('tablet support is enabled and large text stacks Garage content', () => {
  assert.equal(JSON.parse(read('mobile/app.json')).expo.ios.supportsTablet, true);
  const garage = read('mobile/src/app/(tabs)/garage.tsx');
  assert.match(garage, /\(tablet && !largeText\) && styles\.vehicleCardWide/);
  assert.match(garage, /vehicleDetails: \{ flex: 1, minWidth: 0/);
});

test('native changes remain blocked by the installed OTA compatibility guard', () => {
  const { verifyNativeContract } = require('../mobile/scripts/native-release-guard.cjs');
  assert.throws(() => verifyNativeContract(), /reviewed store build/);
});

test('responsive sizing handles phones, tablets, split view and large text', () => {
  const source = ts.transpileModule(read('mobile/src/hooks/use-responsive-layout.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  for (const [width, height] of [[320, 740], [390, 844], [768, 1024], [1024, 768], [1024, 1366], [1366, 1024], [507, 768]]) {
    for (const fontScale of [1, 1.8, 2]) {
      const api = {};
      vm.runInNewContext(source, { exports: api, require: () => ({ useWindowDimensions: () => ({ width, height, fontScale }) }) });
      const layout = api.useResponsiveLayout();
      assert.equal(layout.tablet, Math.min(width, height) >= 600);
      assert.equal(layout.useFieldColumns, width >= 720 && width / fontScale >= 600);
      assert.equal(layout.largeText, fontScale > 1.3);
      assert(layout.horizontalPadding * 2 < width);
    }
  }
});
