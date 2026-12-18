import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('../mobile/node_modules/typescript');
const jpeg = require('../mobile/node_modules/jpeg-js');
const { photoSignature, visuallyIdentical, identicalPhotoPixels } = await import('../mobile/src/lib/photo-identity.ts');
const date = '2026-12-15';
const actor = 'staff-member';
const target = { customerId: 'customer-a', vehicleId: 'vehicle-a' };
const job = { id: 'job-a', customer_id: target.customerId, vehicle_id: target.vehicleId, booking_request_id: 'booking-a', title: 'Major service', reference: 'PSI-0123', job_date: date };
const customer = { user_id: target.customerId, first_name: 'Alex', last_name: 'Sample', email: 'alex@example.invalid' };
const vehicle = { id: target.vehicleId, customer_id: target.customerId, registration: 'ABC123', year: 2020, make: 'Holden', model: 'Commodore', archived_at: null };
const sampleNote = 'Checked the front brakes and spoke with the customer.';
const photoBytes = jpeg.encode({ width: 16, height: 16, data: Buffer.alloc(16 * 16 * 4, 100) }, 85).data;
const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');

function load(file, modules) {
  const exports = {};
  const input = readFileSync(new URL('../mobile/src/' + file, import.meta.url), 'utf8');
  const source = ts.transpileModule(input, {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, {
    exports, require(id) { assert(id in modules, 'Unmapped dependency ' + id); return modules[id]; },
    setTimeout, clearTimeout, ArrayBuffer, Uint8Array, Map, Set, Promise, Date,
  }, { filename: file });
  return exports;
}

function database() {
  const tables = { workshop_jobs: [job], customer_vehicles: [vehicle], vault_records: [], vault_assets: [] };
  const buckets = new Map();
  const log = { uploads: [], publications: 0, failure: null, uploadsCompleted: [], staff: true };
  function from(table) {
    const checks = [];
    let payload, operation = 'select', one = false, max = Infinity;
    const query = {
      select() { return query; },
      eq(key, value) { checks.push(row => row[key] === value); return query; },
      is(key, value) { checks.push(row => (row[key] ?? null) === value); return query; },
      not(key, comparator, value) { assert.equal(comparator, 'is'); checks.push(row => (row[key] ?? null) !== value); return query; },
      in(key, values) { checks.push(row => values.includes(row[key])); return query; },
      like(key, value) { checks.push(row => row[key]?.startsWith(value.slice(0, -1))); return query; },
      lte(key, value) { checks.push(row => row[key] <= value); return query; },
      order() { return query; },
      limit(value) { max = value; return query; },
      insert(rows) { operation = 'insert'; payload = Array.isArray(rows) ? rows : [rows]; return query; },
      update(fields) { operation = 'update'; payload = fields; return query; },
      single() { one = true; return query; },
      maybeSingle() { one = true; return query; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          if (table === 'customer_vehicles' && operation !== 'select') throw new Error('Vehicle data was mutated');
          let rows = tables[table].filter(row => checks.every(check => check(row))).slice(0, max);
          if (operation === 'insert') {
            const keys = table === 'vault_records' ? ['source', 'source_reference'] : ['record_id', 'sha256'];
            if (payload.some(row => tables[table].some(existing => keys.every(key => row[key] === existing[key])))) return { error: { code: '23505' } };
            rows = payload.map(row => ({ id: randomUUID(), ready: false, published_at: null, notes: '', ...row }));
            tables[table].push(...rows);
          }
          if (operation === 'update') {
            if (table === 'vault_records' && payload.published_at && rows.length) {
              log.publications++;
              for (const row of rows) {
                const assets = tables.vault_assets.filter(asset => asset.record_id === row.id);
                assert(assets.every(asset => asset.ready));
              }
            }
            rows.forEach(row => Object.assign(row, payload));
          }
          const data = rows.map(row => ({ ...row }));
          return { data: one ? data[0] ?? null : data, error: null };
        }).then(resolve, reject);
      },
    };
    return query;
  }
  const store = {
    async upload(path, bytes, options) {
      assert.equal(options.upsert, false);
      log.uploads.push(path);
      if (log.failure && path.endsWith(log.failure)) { log.failure = null; throw new Error('Simulated connection loss'); }
      if (buckets.has(path)) return { error: { statusCode: '409', message: 'already exists' } };
      log.uploadsCompleted.push(path);
      buckets.set(path, Buffer.from(bytes));
      return { error: null };
    },
    async createSignedUrl(path) { return { data: { signedUrl: 'private-signed:' + path }, error: null }; },
  };
  return { tables, buckets, log, client: { from, storage: { from: () => store } } };
}

function environment(platform) {
  const db = database();
  const fileUris = platform === 'ios'
    ? { camera: 'file:///Camera/IMG_01.HEIC', library: 'file:///Photos/IMG_02.HEIC', pdf: 'file:///Files/Inspection.pdf' }
    : { camera: 'file:///camera/IMG_01.jpg', library: 'content://media/photos/2', pdf: 'content://documents/inspection' };
  const camera = { uri: fileUris.camera, fileName: platform === 'ios' ? 'IMG_01.HEIC' : 'IMG_01.jpg', mimeType: platform === 'ios' ? 'image/heic' : 'image/jpeg' };
  const library = { uri: fileUris.library, fileName: platform === 'ios' ? 'IMG_02.HEIC' : 'IMG_02.jpg', mimeType: platform === 'ios' ? 'image/heic' : 'image/jpeg' };
  const pdf = { uri: fileUris.pdf, name: 'Inspection.pdf', mimeType: null, lastModified: 0 };
  const preparedImage = index => jpeg.encode({ width: 16, height: 16, data: Buffer.alloc(16 * 16 * 4, index) }, 85).data;
  const sources = new Map([[camera.uri, photoBytes], [library.uri, preparedImage(150)], [pdf.uri, pdfBytes]]);
  let transforms = 0;
  const bytesFor = async uri => {
    const data = sources.get(uri) ?? db.buckets.get(uri.replace(/^private-signed:/, ''));
    assert(data, 'Missing test bytes for ' + uri);
    return Uint8Array.from(data).buffer;
  };
  const { readUploadBytes } = load('lib/upload-file-bytes.ts', {
    'expo-file-system': { File: class {
      constructor(uri) { assert.match(uri, /^(file|content):/); this.uri = uri; }
      arrayBuffer() { return bytesFor(this.uri); }
    } },
    'expo/fetch': { fetch: async uri => ({ ok: true, arrayBuffer: () => bytesFor(uri) }) },
    'react-native': { Platform: { OS: platform } },
  });
  const calls = { camera: 0, library: 0, pdf: 0, allowed: true, cancelLibrary: false };
  const picker = {
    async requestCameraPermissionsAsync() { return { granted: calls.allowed }; },
    async launchCameraAsync(options) { assert.equal(options.allowsEditing, false); calls.camera++; return { canceled: false, assets: [camera] }; },
    async launchImageLibraryAsync(options) {
      assert.equal(options.allowsMultipleSelection, true);
      calls.library++;
      return calls.cancelLibrary ? { canceled: true } : { canceled: false, assets: [library] };
    },
  };
  const crypto = { randomUUID, CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digest: (algorithm, bytes) => webcrypto.subtle.digest(algorithm, bytes) };
  const dateModule = { australianDateToIso: () => date, todayAustralianDate: () => '15/12/2026', formatAustralianDateTime: () => '15/12/2026, 12:00 pm' };
  const adapters = {
    'expo-crypto': crypto,
    'expo-image-manipulator': { SaveFormat: { JPEG: 'jpeg' }, async manipulateAsync(uri) {
      const next = 'file:///cache/converted-' + (++transforms) + '.jpg';
      sources.set(next, sources.get(uri));
      return { uri: next, width: 16, height: 16 };
    } },
    'jpeg-js': jpeg,
    'react-native': { Image: { getSize(uri, done) { done(16, 16); } } },
    '@/lib/supabase': { getSupabaseClient: () => db.client },
    '@/lib/performance-plus': { vaultClient: () => db.client, loadVaultRecords: async () => db.tables.vault_records.filter(row => row.published_at) },
    '@/lib/staff-vault': {},
    '@/lib/upload-file-bytes': { readUploadBytes },
    '@/lib/photo-identity': { photoSignature, visuallyIdentical, identicalPhotoPixels },
    '@/lib/australian-date': dateModule,
    '@/lib/staff-record-publishing': { requireAal2StaffActor: async () => {
      if (!db.log.staff) throw new Error('STAFF_AAL2_REQUIRED');
      return actor;
    } },
  };
  const attachments = load('lib/staff-photo-upload.ts', adapters);
  const api = load('lib/staff-quick-upload.ts', { ...adapters, '@/lib/staff-photo-upload': attachments });
  const docPicker = { async getDocumentAsync(options) {
    assert.equal(options.type, 'application/pdf');
    assert.equal(options.copyToCacheDirectory, true);
    calls.pdf++;
    return { canceled: false, assets: [pdf] };
  } };
  return { db, calls, picker, docPicker, api, sources, adapters, camera, pdf };
}

function mountComposer(env, previewMode = false) {
  const slots = [];
  let stateCursor, pending, tree, busy = false;
  const jsx = (type, props) => ({ type, props: props ?? {} });
  function useState(initial) {
    const index = stateCursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  }
  const component = load('components/staff-quick-upload.tsx', {
    ...env.adapters, 'expo-image-picker': env.picker, 'expo-document-picker': env.docPicker,
    'react': {
      useState, useRef(initial) { return useState(() => ({ current: initial }))[0]; },
      useEffect(effect, dependencies) {
        const index = stateCursor++;
        const previous = slots[index];
        if (!previous || dependencies.some((value, position) => previous.dependencies[position] !== value)) {
          pending.push(() => {
            previous?.cleanup?.();
            slots[index] = { dependencies, cleanup: effect() };
          });
        }
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', ActivityIndicator: 'Spinner', Image: 'Image', StyleSheet: { create: styles => styles } },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    '@/constants/brand': { colors: {} },
    '@/components/ui': { PrimaryButton: 'Button', Field: 'Field', FormInput: 'Input' },
    '@/components/staff-scroll-select': { StaffScrollSelect: 'Select' },
    '@/lib/staff-quick-upload': env.api,
  }).StaffQuickUpload;
  const noop = () => {};
  const props = { customer, vehicle, bookingId: job.booking_request_id, previewMode, onBusyChange: value => { busy = value; }, onDirtyChange: noop, onViewRecords: noop };
  function render() {
    stateCursor = 0;
    pending = [];
    tree = component(props);
    pending.forEach(effect => effect());
  }
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children ?? [])] : [];
  }
  function textOf(node) {
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    return node ? textOf(node.props?.children) : '';
  }
  async function settle() {
    for (let i = 0; i < 150; i++) {
      await new Promise(resolve => setTimeout(resolve, 4));
      render();
      if (!busy && !nodes(tree).some(node => node.type === 'Spinner')) return;
    }
    throw new Error('The composer did not settle.');
  }
  return {
    async start() { render(); await settle(); },
    async press(label) {
      const element = nodes(tree).find(node => node.props.label === label || node.props.accessibilityLabel === label);
      assert(element, 'No control ' + label);
      assert(!element.props.disabled, label + ' was disabled');
      element.props.onPress();
      await settle();
    },
    async typeNote(value) { nodes(tree).find(node => node.type === 'Input').props.onChangeText(value); await settle(); },
    get text() { return nodes(tree).filter(node => node.type === 'Text').map(textOf).join('\n'); },
  };
}

for (const platform of ['ios', 'android']) {
  test(platform + ' picker adapters select and publish photos, original PDF and customer note after review', async () => {
    const env = environment(platform);
    const app = mountComposer(env);
    await app.start();
    await app.press('Take photo');
    await app.press('Photo library');
    await app.press('Add PDF');
    await app.press('Write note');
    await app.typeNote(sampleNote);
    await app.press('Review & publish');
    assert.equal(env.db.tables.vault_records.length, 0, 'Review does not write or publish');
    await app.press('Confirm & publish');
    assert.deepEqual(env.db.tables.vault_records.map(row => row.kind), ['media', 'document', 'service']);
    assert(env.db.tables.vault_records.every(row => row.job_id === job.id && row.vehicle_id === vehicle.id && row.published_at));
    assert.equal(env.db.tables.vault_records.find(record => record.kind === 'service').notes, sampleNote);
    const pdf = env.db.tables.vault_assets.find(asset => asset.mime_type === 'application/pdf');
    assert.deepEqual(env.db.buckets.get(pdf.object_path), pdfBytes);
    assert.equal(env.db.tables.vault_assets.filter(asset => asset.mime_type === 'image/jpeg' && asset.ready).length, 2);
    assert.equal(env.db.log.publications, 1);
    assert.match(app.text, /Published to ABC123/);
  });
}

test('photo permission denial and picker cancellation preserve the existing selection', async () => {
  const env = environment('ios');
  const app = mountComposer(env);
  await app.start();
  await app.press('Take photo');
  env.calls.allowed = false;
  await app.press('Take photo');
  assert.match(app.text, /Allow camera access/);
  env.calls.cancelLibrary = true;
  await app.press('Photo library');
  assert.match(app.text, /1 photo selected/);
  assert.equal(env.calls.camera, 1);
  assert.equal(env.db.tables.vault_records.length, 0);
});

test('a thumbnail interruption keeps the batch private, and retry plus repeated publish does not duplicate the file or note', async () => {
  const env = environment('android');
  const file = { uri: env.camera.uri, mimeType: env.camera.mimeType, name: env.camera.fileName, lastModified: 0 };
  const request = { id: randomUUID(), job, files: { media: [file], document: [] }, note: sampleNote };
  env.db.log.failure = '/thumb.jpg';
  await assert.rejects(env.api.saveQuickUpload(request, () => {}), /Simulated connection loss/);
  const failed = await env.api.openQuickDraft(request.id, job);
  assert(env.api.quickDraftNeedsAttention(failed));
  assert.equal(failed.assets.length, 1);
  assert.equal(failed.assets[0].ready, false);
  assert(failed.records.every(row => !row.published_at));
  await assert.rejects(env.api.publishQuickUpload(failed), /Finish the pending files/);
  const ready = await env.api.saveQuickUpload(request, () => {});
  assert(!env.api.quickDraftNeedsAttention(ready));
  assert.equal(env.db.log.uploadsCompleted.length, 2);
  await env.api.publishQuickUpload(ready);
  await env.api.publishQuickUpload(ready);
  await env.api.saveQuickUpload(request, () => {});
  assert.equal(env.db.tables.vault_assets.length, 1);
  assert.equal(env.db.tables.vault_records.length, 2);
  assert.equal(env.db.log.publications, 1);
});

test('invalid PDFs stay unpublished, and a reopened private draft can finish with the original PDF', async () => {
  const env = environment('ios');
  const request = { id: randomUUID(), job, files: { media: [], document: [{ ...env.pdf, mimeType: 'application/pdf' }] }, note: sampleNote };
  env.sources.set(env.pdf.uri, Buffer.from('not a PDF'));
  await assert.rejects(env.api.saveQuickUpload(request, () => {}), /valid PDF/);
  assert.equal(env.db.log.uploads.length, 0);
  const drafts = await env.api.loadQuickDrafts(target);
  assert.equal(drafts.length, 1);
  assert(env.api.quickDraftNeedsAttention(drafts[0]));
  env.sources.set(env.pdf.uri, pdfBytes);
  const saved = await env.api.saveQuickUpload({ ...request, note: 'Updated inspection note.' }, () => {});
  assert(!env.api.quickDraftNeedsAttention(saved));
  assert(saved.records.every(row => !row.published_at));
  assert.equal(saved.records.find(row => row.kind === 'service').notes, 'Updated inspection note.');
});

test('missing MFA, an archived vehicle and a wrong booking all reject writes', async () => {
  const env = environment('android');
  const request = { id: randomUUID(), job, files: { media: [], document: [] }, note: sampleNote };
  env.db.log.staff = false;
  await assert.rejects(env.api.saveQuickUpload(request, () => {}), /AAL2_REQUIRED/);
  env.db.log.staff = true;
  await assert.rejects(env.api.saveQuickUpload({ ...request, job: { ...job, booking_request_id: 'unrelated' } }, () => {}), /verified vehicle and visit/);
  env.db.tables.customer_vehicles[0] = { ...vehicle, archived_at: date };
  await assert.rejects(env.api.saveQuickUpload(request, () => {}), /verified vehicle and visit/);
  assert.equal(env.db.tables.vault_records.length, 0);
});

test('the visual preview can rehearse uploads without reading a real picker or writing data', async () => {
  const env = environment('ios');
  const app = mountComposer(env, true);
  await app.start();
  await app.press('Take photo');
  await app.press('Add PDF');
  await app.press('Review & publish');
  await app.press('Confirm & publish');
  assert.equal(env.calls.camera + env.calls.library + env.calls.pdf, 0);
  assert.equal(env.db.tables.vault_records.length, 0);
  assert.match(app.text, /Sample review only/);
});
