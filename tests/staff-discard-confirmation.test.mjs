import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(new URL('../mobile/package.json', import.meta.url));
const ts = require('typescript');
const source = file => readFileSync(new URL(`../mobile/src/${file}`, import.meta.url), 'utf8');
const jsx = (type, props) => ({ type, props: props ?? {} });

// Exercise the actual TSX hook and StaffModal boundary. The host models the
// documented RN iOS native presentation lifetime: visible=false starts, but
// does not finish, dismissal. Android/web remove the modal in the same commit.
function mount(os) {
  const slots = [];
  let cursor = 0, effects = [], result, nativeModal, nativePresented = false;
  let dismissCalls = 0;
  const modules = {
    react: {
      useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value; }]; },
      useCallback: callback => callback,
      useEffect: callback => effects.push(callback),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Modal: 'NativeModal', View: 'View', ScrollView: 'ScrollView', Text: 'Text', Pressable: 'Pressable', Keyboard: { dismiss: () => dismissCalls++ }, Platform: { OS: os }, StyleSheet: { create: s => s } },
    'react-native-safe-area-context': { SafeAreaProvider: 'Provider', SafeAreaView: 'Safe' },
    '@/constants/brand': { colors: {}, spacing: { md: 16, lg: 24 } },
  };
  function execute(code) {
    const module = { exports: {} };
    vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, {
      exports: module.exports, require: id => { assert(id in modules, `Unexpected dependency ${id}`); return modules[id]; },
    });
    return module.exports;
  }
  modules['@/components/staff-modal'] = execute(source('components/staff-modal.tsx'));
  const { useStaffDiscardConfirmation } = execute(process.env.PSI_DISCARD_ORIGINAL ? readFileSync(process.env.PSI_DISCARD_ORIGINAL, 'utf8') : source('hooks/use-staff-discard-confirmation.tsx'));
  function render() {
    cursor = 0; effects = [];
    result = useStaffDiscardConfirmation();
    nativeModal = result.discardDialog.type(result.discardDialog.props);
    assert.equal(nativeModal.type, 'NativeModal');
    if (nativeModal.props.visible) nativePresented = true;
    else if (os !== 'ios') nativePresented = false;
    effects.forEach(effect => effect());
  }
  function locate(node, label) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) return node.map(child => locate(child, label)).find(Boolean);
    if (node.type === 'Pressable' && node.props.children?.props?.children === label) return node;
    return locate(node.props.children, label);
  }
  render();
  return {
    request(action) { result.confirmDiscard(action); render(); },
    button(label) { const b = locate(nativeModal.props.children, label); assert(b, label); return b.props.onPress; },
    press(label) { this.button(label)(); render(); },
    back() { nativeModal.props.onRequestClose(); render(); },
    commit: render,
    finish() { assert.equal(nativeModal.props.visible, false); nativePresented = false; nativeModal.props.onDismiss?.(); render(); },
    presented: () => nativePresented,
    visible: () => nativeModal.props.visible,
    get dismissCalls() { return dismissCalls; },
  };
}

test('iPhone customer invitation/link navigation waits for native confirmation dismissal', () => {
  const ui = mount('ios');
  let screen = 'pending customer link', calls = 0;
  ui.request(() => { calls++; screen = ui.presented() ? 'stuck dark modal' : 'customer destination'; });
  assert.equal(ui.visible(), true);
  assert.equal(ui.dismissCalls, 1);
  ui.press('Discard changes');
  assert.equal(ui.visible(), false);
  assert.equal(ui.presented(), true);
  assert.equal(screen, 'pending customer link', 'do not navigate under the native fading presentation');
  assert.equal(calls, 0);
  ui.finish();
  assert.equal(screen, 'customer destination');
  assert.equal(calls, 1);
  ui.finish();
  assert.equal(calls, 1, 'duplicate onDismiss must not replay action');
});

test('rapid taps and competing link actions cannot override or run a pending iOS choice', () => {
  const ui = mount('ios');
  const calls = [];
  ui.request(() => calls.push('first'));
  const discard = ui.button('Discard changes');
  discard(); discard();
  ui.commit();
  ui.request(() => calls.push('second'));
  ui.back();
  assert.deepEqual(calls, []);
  ui.finish();
  assert.deepEqual(calls, ['first']);
  ui.request(() => calls.push('next'));
  ui.press('Discard changes'); ui.finish();
  assert.deepEqual(calls, ['first', 'next']);
});

test('Keep editing and device-close never discard or perform the queued account action', () => {
  for (const choice of ['Keep editing', 'native close']) {
    const ui = mount('ios');
    let calls = 0;
    ui.request(() => calls++);
    if (choice === 'native close') ui.back(); else ui.press(choice);
    ui.finish();
    assert.equal(calls, 0);
    ui.request(() => calls++);
    ui.press('Discard changes'); ui.finish();
    assert.equal(calls, 1, 'next link attempt remains usable');
  }
});

for (const platform of ['android', 'web']) test(`${platform} completes only after hidden commit without relying on iOS callback`, () => {
  const ui = mount(platform);
  const calls = [];
  ui.request(() => calls.push(ui.presented()));
  ui.button('Discard changes')();
  assert.deepEqual(calls, []);
  ui.commit();
  assert.deepEqual(calls, [false]);
  ui.finish(); assert.deepEqual(calls, [false]);
  ui.request(() => calls.push('unexpected'));
  ui.press('Keep editing'); assert.deepEqual(calls, [false]);
});
