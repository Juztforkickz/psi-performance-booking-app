import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { xeroImportFailureMessage } from '../mobile/src/lib/xero-import-feedback.ts';
import { xeroWorkshopJobReference } from '../mobile/src/lib/xero-workshop-reference.ts';

const require = createRequire(import.meta.url);
const ts = require('../mobile/node_modules/typescript');
const componentRoot = new URL('../mobile/src/components/', import.meta.url);
const snapshot = {
  customers: [
    { user_id: 'customer-a', first_name: 'Alice', email: 'alice@example.test' },
    { user_id: 'customer-b', first_name: 'Bob', email: 'bob@example.test' },
  ],
  vehicles: [
    { id: 'vehicle-a', customer_id: 'customer-a', year: 2020, make: 'Holden', model: 'Test A', registration: 'TEST-A' },
    { id: 'vehicle-b', customer_id: 'customer-b', year: 2022, make: 'Ford', model: 'Test B', registration: 'TEST-B' },
  ],
  workshopContacts: [],
  workshopVehicles: [],
};

// Exercise the actual TSX exports with a small host adapter. This tests workflow
// state and actions without native modules, network calls or customer records;
// browser/device checks still cover React scheduling and rendered layout.
function mountComponent(filename, exportName, props, moduleOverrides = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let tree = [];
  const jsx = (type, attributes, key) => ({ type, props: attributes ?? {}, key });
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
      useMemo: factory => factory(),
      useCallback: callback => callback,
      useEffect: callback => effects.push(callback),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', SafeAreaProvider: 'SafeAreaProvider' },
    'react-native': {
      View: 'View', Text: 'Text', Pressable: 'Pressable', Modal: 'Modal', ActivityIndicator: 'ActivityIndicator',
      ScrollView: 'ScrollView', Image: 'Image', TextInput: 'TextInput', KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: 'ios' },
      StyleSheet: { create: styles => styles },
    },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    'expo-document-picker': {},
    'expo-image-picker': {},
    '@/components/ui': { PrimaryButton: 'Button', Field: 'Field', FormInput: 'Input' },
    '@/components/calendar-date-field': { CalendarDateField: 'CalendarDateField' },
    '@/components/month-calendar-picker': { MonthCalendarPicker: 'MonthCalendarPicker' },
    '@/components/staff-scroll-select': { StaffScrollSelect: 'Select' },
    '@/components/staff-xero-directory': { StaffXeroDirectory: 'XeroDirectory' },
    '@/components/staff-record-publisher': { StaffRecordPublisher: 'LegacyPublisher' },
    '@/components/staff-vault-publisher': { StaffVaultPublisher: 'VaultPublisher' },
    '@/components/staff-vehicle-history': { StaffVehicleHistory: 'StaffVehicleHistory' },
    '@/constants/brand': { colors: {}, spacing: { sm: 8, md: 16, lg: 24 } },
    '@/lib/australian-date': { todayAustralianDate: () => '09/09/2026', australianDateToIso: () => '2026-09-09', isoDateToAustralian: () => '09/09/2026' },
    '@/lib/booking': { isEligibleBookingDate: () => true },
    '@/lib/review-environment': { REVIEW_ENVIRONMENT: { enabled: false } },
    '@/lib/staff-record-publishing': {},
    '@/lib/staff-vault': {},
    '@/lib/staff-photo-upload': {},
    '@/lib/xero-import-feedback': { xeroImportFailureMessage },
    '@/lib/xero-workshop-reference': { xeroWorkshopJobReference },
    '@/lib/performance-plus': { PUBLISHABLE_VAULT_KINDS: ['service', 'dyno', 'invoice', 'media', 'document'], VAULT_LABELS: {} },
    '@/lib/supabase': { SUPABASE_CONNECTION: {} },
    '@/lib/staff-portal': {},
    '@/hooks/use-staff-discard-confirmation': { useStaffDiscardConfirmation: () => ({ confirmDiscard: action => action(), discardDialog: null }) },
    ...moduleOverrides,
  };
  const modalModule = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('staff-modal.tsx', componentRoot), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    exports: modalModule.exports,
    require(id) { assert(id in modules, `Unexpected modal dependency: ${id}`); return modules[id]; },
  });
  modules['@/components/staff-modal'] = modalModule.exports;
  const result = { exports: {} };
  const componentSource = readFileSync(new URL(filename, componentRoot), 'utf8')
    + (exportName === 'XeroImportReviewCard' ? '\nexport { XeroImportReviewCard };' : '');
  const source = ts.transpileModule(componentSource, {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, {
    exports: result.exports,
    module: result,
    require(id) { assert(id in modules, `Unexpected dependency: ${id}`); return modules[id]; },
    setTimeout, clearTimeout,
  }, { filename: fileURLToPath(new URL(filename, componentRoot)) });

  function expand(node) {
    if (node == null || typeof node === 'boolean') return [];
    if (Array.isArray(node)) return node.flatMap(expand);
    if (typeof node !== 'object') return [node];
    if (typeof node.type === 'function') return expand(node.type(node.props));
    if (node.type === 'Modal' && !node.props.visible) return [];
    return [{ ...node, children: expand(node.props.children) }];
  }
  function nodes(children = tree) {
    return children.flatMap(node => typeof node === 'object' ? [node, ...nodes(node.children)] : []);
  }
  function text(node) {
    return typeof node === 'object' ? node.children.map(text).join('') : String(node);
  }
  function render() {
    cursor = 0;
    effects = [];
    tree = expand(result.exports[exportName](props));
    effects.forEach(effect => effect());
  }
  return {
    render,
    find(type, predicate = () => true) { return nodes().find(node => node.type === type && predicate(node)); },
    count(type) { return nodes().filter(node => node.type === type).length; },
    press(label) {
      const node = nodes().find(candidate =>
        (candidate.type === 'Button' && candidate.props.label === label)
        || (candidate.type === 'Pressable' && text(candidate).startsWith(label)));
      assert(node, `Missing action: ${label}`);
      assert(!node.props.disabled, `Action disabled: ${label}`);
      node.props.onPress();
      render();
    },
    select(label, value) {
      const selector = nodes().find(node => node.type === 'Select' && node.props.label === label);
      assert(selector, `Missing selector: ${label}`);
      selector.props.onChange(value);
      render();
    },
    input(label, value) {
      const field = nodes().find(node => node.type === 'Field' && node.props.label === label);
      assert(field, `Missing field: ${label}`);
      const input = nodes(field.children).find(node => node.type === 'Input');
      assert(input, `Missing input: ${label}`);
      input.props.onChangeText(value);
      render();
    },
  };
}

function workflow(props = {}) {
  const component = mountComponent('staff-record-workflow.tsx', 'StaffRecordWorkflow', { snapshot, ...props });
  component.render();
  return component;
}

test('record creation requires an explicit customer and a vehicle belonging to that customer', () => {
  const flow = workflow();
  assert(flow.find('Button', node => node.props.label === 'Continue').props.disabled);
  assert.equal(flow.count('LegacyPublisher') + flow.count('VaultPublisher'), 0);
  flow.select('Customer', 'customer-a');
  assert.deepEqual(Array.from(flow.find('Select', node => node.props.label === 'Vehicle').props.options, option => option.value), ['vehicle-a']);
  flow.select('Vehicle', 'vehicle-b');
  assert(flow.find('Button', node => node.props.label === 'Continue').props.disabled);
  flow.select('Vehicle', 'vehicle-a');
  flow.press('Continue');
  assert.equal(flow.count('Select'), 0);
  flow.press('Add invoice');
  const form = flow.find('LegacyPublisher');
  assert.equal(form.props.initialCustomerId, 'customer-a');
  assert.equal(form.props.initialVehicleId, 'vehicle-a');
  assert(form.props.fixedIdentity);
  assert(form.props.compact);
});

test('booking/customer shortcuts advance only when both customer and vehicle match', () => {
  const valid = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-a' });
  assert.equal(valid.count('Select'), 0);
  valid.press('Photos');
  assert.equal(valid.find('VaultPublisher').props.initialVehicleId, 'vehicle-a');
  const mismatch = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-b' });
  assert.equal(mismatch.count('Select'), 2);
  assert(mismatch.find('Button', node => node.props.label === 'Continue').props.disabled);
  const unknown = workflow({ customerId: 'missing', vehicleId: 'vehicle-a' });
  assert(unknown.find('Button', node => node.props.label === 'Continue').props.disabled);
});

test('changing vehicle protects dirty details and discarding starts a fresh form', () => {
  const flow = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-a' });
  flow.press('Add invoice');
  const original = flow.find('LegacyPublisher');
  original.props.onDirtyChange(true);
  flow.render();
  flow.press('Change vehicle');
  assert.equal(flow.count('Modal'), 1);
  flow.press('Keep editing');
  assert.equal(flow.find('LegacyPublisher').key, original.key);
  flow.press('Change vehicle');
  flow.press('Discard changes');
  assert.equal(flow.count('LegacyPublisher'), 0);
  assert.equal(flow.count('Select'), 2);
  flow.select('Customer', 'customer-b');
  assert.equal(flow.find('Select', node => node.props.label === 'Vehicle').props.value, '');
  flow.select('Vehicle', 'vehicle-b');
  flow.press('Continue');
  flow.press('Add invoice');
  assert.notEqual(flow.find('LegacyPublisher').key, original.key);
  assert.equal(flow.find('LegacyPublisher').props.initialCustomerId, 'customer-b');
  assert.equal(flow.find('LegacyPublisher').props.initialVehicleId, 'vehicle-b');
});

test('registered header/hardware back respects busy publishing and unsaved changes', () => {
  let back = null;
  const flow = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-a', onBackHandlerChange: handler => { back = handler; } });
  assert.equal(typeof back, 'function');
  flow.press('Photos');
  flow.find('VaultPublisher').props.onDirtyChange(true);
  flow.find('VaultPublisher').props.onBusyChange(true);
  flow.render();
  back();
  flow.render();
  assert.equal(flow.count('Modal'), 0);
  assert(flow.find('VaultPublisher'));
  flow.find('VaultPublisher').props.onBusyChange(false);
  flow.render();
  back();
  flow.render();
  assert.equal(flow.count('Modal'), 1);
  flow.press('Keep editing');
  assert(flow.find('VaultPublisher'));
});

for (const [filename, exportName, extra] of [
  ['staff-record-publisher.tsx', 'StaffRecordPublisher', { fixedType: 'invoice' }],
  ['staff-vault-publisher.tsx', 'StaffVaultPublisher', { fixedKind: 'media' }],
]) {
  test(`${exportName} hides repeated identity and refuses a mismatched fixed identity`, () => {
    const props = { snapshot, initialCustomerId: 'customer-a', initialVehicleId: 'vehicle-a', fixedIdentity: true, compact: true, ...extra };
    const valid = mountComponent(filename, exportName, props);
    valid.render();
    assert.equal(valid.count('Select'), 0);
    assert(valid.find('Button', node => node.props.label === 'Publish'));
    const invalid = mountComponent(filename, exportName, { ...props, initialVehicleId: 'vehicle-b' });
    invalid.render();
    assert.equal(invalid.count('Button'), 0);
  });
}

test('preview record workflow passes preview protection to invoice publishing', () => {
  const flow = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-a', previewMode: true });
  flow.press('Add invoice');
  assert.equal(flow.find('LegacyPublisher').props.previewMode, true);
});

test('invoice actions clearly separate viewing saved invoices from adding one invoice', () => {
  const flow = workflow({ customerId: 'customer-a', vehicleId: 'vehicle-a' });
  assert(flow.find('Pressable', node => node.props.accessibilityLabel === 'Add invoice'));
  assert(flow.find('Pressable', node => node.props.accessibilityLabel === 'View invoices and vehicle records'));
  flow.press('Add invoice');
  assert.equal(flow.count('LegacyPublisher'), 1);
  assert.equal(flow.count('VaultPublisher'), 0);
});

for (const fixedType of ['repair', 'recommendation', 'dyno', 'invoice']) {
  test(`preview ${fixedType} records allow form editing but cannot publish or open a file picker`, () => {
    let operations = 0;
    const forbidden = () => { operations++; throw new Error('Preview performed a protected operation'); };
    const component = mountComponent('staff-record-publisher.tsx', 'StaffRecordPublisher', {
      snapshot, initialCustomerId: 'customer-a', initialVehicleId: 'vehicle-a', fixedIdentity: true, fixedType, previewMode: true,
    }, {
      'expo-document-picker': { getDocumentAsync: forbidden },
      '@/lib/staff-record-publishing': { publishPsiDyno: forbidden, publishPsiInvoice: forbidden, publishPsiRecommendation: forbidden, publishPsiRepair: forbidden },
    });
    component.render();
    const input = component.find('Input');
    assert.equal(input.props.editable, true);
    input.props.onChangeText('Example record');
    component.render();
    component.press('I checked the customer');
    const publish = component.find('Button', node => node.props.label === 'Preview only · Publish');
    assert.equal(publish.props.disabled, true);
    publish.props.onPress(); // Handler must remain safe even if a host invokes a disabled control.
    const picker = component.find('Button', node => node.props.label === 'Choose PDF');
    if (picker) { assert.equal(picker.props.disabled, true); picker.props.onPress(); }
    assert.equal(operations, 0);
  });
}

test('preview vault forms cannot pick files, create a job, publish, or download a job manifest', () => {
  let operations = 0;
  const forbidden = () => { operations++; throw new Error('Preview performed a protected operation'); };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultPublisher', {
    snapshot, initialCustomerId: 'customer-a', initialVehicleId: 'vehicle-a', fixedIdentity: true, fixedKind: 'media', previewMode: true,
  }, {
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', Platform: { OS: 'web' }, StyleSheet: { create: styles => styles } },
    'expo-document-picker': { getDocumentAsync: forbidden },
    'expo-image-picker': { launchImageLibraryAsync: forbidden },
    '@/lib/staff-vault': { createOrFindWorkshopJob: forbidden, publishVaultRecord: forbidden },
    '@/lib/staff-photo-upload': { publishVehiclePhotos: forbidden },
  });
  component.render();
  component.input('Notes', 'Example photos');
  component.render();
  component.press('I checked the customer');
  assert.equal(component.find('Button', node => node.props.label === 'Download PC folder file'), undefined);
  for (const label of ['Preview only · Publish']) {
    const control = component.find('Button', node => node.props.label === label);
    assert.equal(control.props.disabled, true);
    control.props.onPress();
  }
  for (const label of ['Upload photos', 'Upload file']) {
    const control = component.find('Pressable', node => node.props.accessibilityLabel === label);
    assert.equal(control.props.disabled, true);
    control.props.onPress();
  }
  assert.equal(operations, 0);
});

test('Photos opens the library first, maps selected photos and publishes without a stage', async () => {
  const calls = [];
  let published;
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultPublisher', {
    snapshot, initialCustomerId: 'customer-a', initialVehicleId: 'vehicle-a', fixedIdentity: true, fixedKind: 'media', compact: true,
  }, {
    'expo-image-picker': { launchImageLibraryAsync: async options => {
      calls.push(options);
      return { canceled: false, assets: [{ uri: 'file:///photo.heic', fileName: 'IMG_1234.HEIC', mimeType: 'image/heic', fileSize: 1234 }, { uri: 'file:///photo.jpg' }] };
    } },
    'expo-document-picker': { getDocumentAsync: () => { throw new Error('Photos opened Files'); } },
    '@/lib/staff-photo-upload': { publishVehiclePhotos: async input => { published = input; return { uploaded: 2, skipped: 0, failed: [], errors: [] }; } },
  });
  component.render();
  assert.equal(component.count('Pressable'), 3); // Two upload actions and the existing confirmation.
  component.find('Pressable', node => node.props.accessibilityLabel === 'Upload photos').props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  component.render();
  assert.deepEqual(Array.from(calls[0].mediaTypes), ['images']);
  assert.equal(calls[0].allowsMultipleSelection, true);
  assert.equal(calls[0].allowsEditing, false);
  assert.equal(component.find('Field', node => node.props.label === 'PSI job reference'), undefined);
  assert.equal(component.find('Field', node => node.props.label === 'Title'), undefined);
  assert.equal(component.count('CalendarDateField'), 0);
  component.press('I checked the customer');
  component.press('Publish');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.phase, undefined);
  assert.equal(published.customerId, 'customer-a');
  assert.equal(published.vehicleId, 'vehicle-a');
  assert.equal(published.runStage, undefined);
  assert.equal(published.files[0].name, 'IMG_1234.HEIC');
  assert.equal(published.files[0].mimeType, 'image/heic');
  assert.equal(published.files[1].name, 'Photo 2.jpg');
  assert.equal(published.files[1].mimeType, 'image/jpeg');
});

test('Photos retains file selection when the library is cancelled and dyno stages stay available', async () => {
  let libraryCalls = 0;
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultPublisher', {
    snapshot, initialCustomerId: 'customer-a', initialVehicleId: 'vehicle-a', fixedIdentity: true, fixedKind: 'media',
  }, {
    'expo-document-picker': { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: 'file:///report.pdf', name: 'Report.pdf', mimeType: 'application/pdf' }] }) },
    'expo-image-picker': { launchImageLibraryAsync: async () => { libraryCalls++; return { canceled: true, assets: null }; } },
  });
  component.render();
  component.find('Pressable', node => node.props.accessibilityLabel === 'Upload file').props.onPress();
  await new Promise(resolve => setImmediate(resolve)); component.render();
  assert(component.find('Button', node => node.props.label === 'Clear files'));
  component.find('Pressable', node => node.props.accessibilityLabel === 'Upload photos').props.onPress();
  await new Promise(resolve => setImmediate(resolve)); component.render();
  assert.equal(libraryCalls, 1);
  assert(component.find('Button', node => node.props.label === 'Clear files'));
  const dyno = mountComponent('staff-vault-publisher.tsx', 'StaffVaultPublisher', { snapshot, fixedKind: 'dyno' });
  dyno.render();
  assert.equal(dyno.count('Pressable'), 4); // Three dyno stages and confirmation.
  assert(dyno.find('Button', node => node.props.label === 'Choose PDFs'));
});

test('preview imports never load protected records, including their mount effect', async () => {
  let operations = 0;
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { previewMode: true }, {
    '@/lib/performance-plus': { vaultClient: () => { operations++; throw new Error('Preview queried protected records'); } },
  });
  component.render();
  const refresh = component.find('Button', node => node.props.label === 'Refresh');
  assert.equal(refresh.props.disabled, true);
  refresh.props.onPress();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(operations, 0);
});

test('invoice matching inspects Xero first and uses its fresh number and date for the existing job lookup', async () => {
  const calls = [];
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot,
    item: { id: 'queue-a', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { invoiceNumber: 'OLD', invoiceDate: '2026-09-09' } },
    onDone: async () => { calls.push('refresh'); },
  }, {
    '@/lib/performance-plus': { aud: () => 'A$0', vaultClient: () => ({ rpc: async (name, args) => { calls.push([name, args]); return {}; } }) },
    '@/lib/staff-vault': { createOrFindWorkshopJob: async args => { calls.push(['job', args]); return { id: 'existing-job' }; } },
    '@/lib/supabase': { getSupabaseClient: () => ({ functions: { invoke: async (name, args) => {
      calls.push([name, args.body]);
      return args.body.action === 'inspect_invoice'
        ? { data: { identifiers: { invoiceNumber: 'INV-1646', invoiceDate: '2026-09-28', descriptionRegistration: 'TESTA' } } }
        : { data: { results: [{ status: 'imported' }] } };
    } } }) },
  });
  component.render();
  component.select('Choose action', 'match');
  component.select('Customer', 'customer-a');
  component.select('Vehicle', 'vehicle-a');
  component.press('I checked the Xero contact');
  component.press('Match and import invoice');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls[0][1].action, 'inspect_invoice');
  assert.equal(calls[1][0], 'job');
  assert.equal(calls[1][1].date, '2026-09-28');
  assert.equal(calls[1][1].title, 'Xero invoice INV-1646');
  assert.equal(calls[1][1].reuseExistingVehicleDate, true);
  assert.equal(calls[2][0], 'confirm_xero_import_match');
  assert.equal(calls[2][1].p_job_id, 'existing-job');
  assert.equal(calls[3][1].queueId, 'queue-a');
  assert.equal(calls[4], 'refresh');
});

test('failed fresh inspection preserves the selection and cannot create a job or confirm an invoice', async () => {
  const forbidden = () => { throw new Error('Inspection failure allowed publication'); };
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot,
    item: { id: 'queue-a', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { invoiceNumber: 'INV-1646', invoiceDate: '2026-09-28' } },
    onDone: forbidden,
  }, {
    '@/lib/performance-plus': { aud: () => 'A$0', vaultClient: forbidden },
    '@/lib/staff-vault': { createOrFindWorkshopJob: forbidden },
    '@/lib/supabase': { getSupabaseClient: () => ({ functions: { invoke: async () => ({ data: { error: 'xero_invoice_details_required' } }) } }) },
  });
  component.render();
  component.select('Choose action', 'match');
  component.select('Customer', 'customer-a');
  component.select('Vehicle', 'vehicle-a');
  component.press('I checked the Xero contact');
  component.press('Match and import invoice');
  await new Promise(resolve => setTimeout(resolve, 0));
  component.render();
  assert.equal(component.find('Select', node => node.props.label === 'Vehicle').props.value, 'vehicle-a');
  assert(component.find('Text', node => node.children.join('').includes('sent Xero sales invoice in AUD')));
});

test('review invoice can move a matching workshop name and registration to awaiting account', async () => {
  const calls = [];
  const workshopSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-mazz', display_name: 'MAREK ZAWADZKI', email: 'mazz@example.test', status: 'active' }],
    workshopVehicles: [{ id: 'workshop-ranger', workshop_contact_id: 'contact-mazz', registration: 'BSQ453', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot: workshopSnapshot,
    item: { id: 'queue-mazz', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { contactName: 'Marek Zawadzki', invoiceNumber: 'INV-1651', invoiceDate: '2026-09-30', reference: 'RANGER SERVICE MAJOR BSQ453 ALL FILTERS' } },
    onDone: async () => { calls.push('review'); },
    onMovedToWaiting: async () => { calls.push('waiting'); },
  }, {
    '@/lib/performance-plus': { aud: () => 'AUD 0.00', vaultClient: () => ({ rpc: async (name, args) => { calls.push([name, args]); return { error: null }; } }) },
  });
  component.render();
  component.select('Choose action', 'waiting');
  assert(component.find('Text', node => node.children.join('').startsWith('Verified workshop match · MAREK ZAWADZKI · BSQ453')));
  component.press('Move to awaiting account');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls[0][0], 'save_xero_waiting_workspace');
  assert.equal(calls[0][1].p_queue_id, 'queue-mazz');
  assert.equal(calls[0][1].p_workshop_contact_id, 'contact-mazz');
  assert.equal(calls[0][1].p_workshop_vehicle_id, 'workshop-ranger');
  assert.equal(calls[0][1].p_create_workspace, true);
  assert.equal(calls[1], 'waiting');
});

test('review invoice offers a checked waiting account workflow without an automatic registration match', () => {
  const workshopSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-mazz', display_name: 'MAREK ZAWADZKI', email: 'mazz@example.test', status: 'active' }],
    workshopVehicles: [{ id: 'workshop-ranger', workshop_contact_id: 'contact-mazz', registration: 'OTHER1', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot: workshopSnapshot,
    item: { id: 'queue-mazz', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { contactName: 'Mazztek Performance', invoiceNumber: 'INV-1651', invoiceDate: '2026-09-30', reference: 'RANGER SERVICE MAJOR BSQ453 ALL FILTERS' } },
    onDone: async () => undefined,
  });
  component.render();
  assert.equal(component.find('Button', node => node.props.label === 'Move to awaiting account'), undefined);
  assert(component.find('Select', node => node.props.label === 'Choose action').props.options.some(option => option.value === 'waiting'));
  component.select('Choose action', 'waiting');
  assert(component.find('Select', node => node.props.label === 'Waiting customer'));
  assert.equal(component.find('Select', node => node.props.label === 'Customer'), undefined);
});

test('owner can manually send an existing workshop customer invoice to waiting', async () => {
  const calls = [];
  const workshopSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-mazz', display_name: 'MAREK ZAWADZKI', email: 'mazz@example.test', mobile: null, status: 'active' }],
    workshopVehicles: [{ id: 'workshop-ranger', workshop_contact_id: 'contact-mazz', registration: 'BSQ453', year: 2021, make: 'FORD', model: 'RANGER', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot: workshopSnapshot,
    item: { id: 'queue-mazz', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { contactName: 'Mazztek Performance', invoiceNumber: 'INV-1651', invoiceDate: '2026-09-30', invoiceStatus: 'PAID', reference: 'RANGER SERVICE' } },
    onDone: async () => undefined,
    onMovedToWaiting: async () => { calls.push('waiting'); },
  }, {
    '@/lib/performance-plus': { aud: () => 'AUD 0.00', vaultClient: () => ({ rpc: async (name, args) => { calls.push([name, args]); return { error: null }; } }) },
  });
  component.render();
  component.select('Choose action', 'waiting');
  component.select('Waiting customer', 'contact-mazz');
  component.select('Waiting vehicle', 'workshop-ranger');
  component.press('I checked the Xero contact and registration');
  component.press('Move selected invoice to waiting');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls[0][0], 'save_xero_waiting_workspace');
  assert.equal(calls[0][1].p_workshop_vehicle_id, 'workshop-ranger');
  assert.equal(calls[0][1].p_create_workspace, true);
  assert.equal(calls[1], 'waiting');
});

test('owner can create a workshop customer while moving an invoice to waiting', async () => {
  const calls = [];
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot,
    item: { id: 'queue-new', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { contactName: 'New Customer', invoiceNumber: 'INV-1700', invoiceDate: '2026-10-07', invoiceStatus: 'PAID', reference: 'SERVICE NEW123' } },
    onDone: async () => undefined,
    onMovedToWaiting: async () => { calls.push('waiting'); },
  }, {
    '@/lib/performance-plus': { aud: () => 'AUD 0.00', vaultClient: () => ({ rpc: async (name, args) => { calls.push([name, args]); return { error: null }; } }) },
  });
  component.render();
  component.select('Choose action', 'new_customer');
  component.input('Email', 'new@example.test');
  component.input('Registration', 'NEW123');
  component.input('Year', '2020');
  component.input('Make', 'Holden');
  component.input('Model', 'Commodore');
  component.press('I checked these details');
  component.press('Save customer and move invoice to waiting');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls[0][0], 'save_xero_waiting_workspace');
  assert.equal(calls[0][1].p_details.registration, 'NEW123');
  assert.equal(calls[1], 'waiting');
});

test('action choices have no subtitles and a verified Xero contact enters the reviewed waiting flow', async () => {
  const calls = [];
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot,
    item: { id: 'test-queue', status: 'needs_review', reason: 'verified_customer_link_required',
      identifiers: { contactName: 'Sample Xero Customer', invoiceNumber: 'INV-TEST', invoiceDate: '2026-12-17', invoiceStatus: 'PAID', descriptionRegistration: 'DEMO123' } },
    onDone: async () => undefined,
  }, {
    '@/lib/performance-plus': { aud: () => 'AUD 0.00', vaultClient: () => ({ rpc: async (name, args) => { calls.push([name, args]); return { data: { workspaceJobId: 'test-job' }, error: null }; } }) },
  });
  component.render();
  const options = component.find('Select', node => node.props.label === 'Choose action').props.options;
  assert.equal(options.length, 4);
  assert(options.every(option => !option.sublabel));
  component.select('Choose action', 'waiting');
  component.press('Find in Xero');
  const id = '5149d499-fdc8-4d96-b7d8-81651b688f84';
  component.find('XeroDirectory').props.onContact({ id, name: 'Sample Xero Customer', email: 'xero@example.invalid',
    mobile: '0400123456', vehicle: { registration: 'DEMO123', year: '2020', make: 'Holden', model: 'Commodore' } });
  component.render();
  assert.equal(calls.length, 0);
  component.press('I checked these details');
  component.press('Save customer and move invoice to waiting');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls[0][0], 'save_xero_waiting_workspace');
  assert.equal(calls[0][1].p_xero_contact_id, id);
  assert.equal(calls[0][1].p_details.email, 'xero@example.invalid');
  assert.equal(calls[0][1].p_details.mobile, '0400123456');
  assert.equal(calls[0][1].p_details.registration, 'DEMO123');
  assert.equal(calls[0][1].p_details.year, 2020);
  assert.equal(calls[0][1].p_details.make, 'Holden');
  assert.equal(calls[0][1].p_details.model, 'Commodore');
  assert.equal(calls[0][1].p_create_workspace, true);
});

test('imports hide archived duplicate repair records in both the query and client result', () => {
  const source = readFileSync(new URL('../mobile/src/components/staff-vault-publisher.tsx', import.meta.url), 'utf8');
  assert.match(source, /\.not\('title', 'like', 'ARCHIVED DUPLICATE%'\)/u);
  assert.match(source, /filter\(record => !record\.title\.toUpperCase\(\)\.startsWith\('ARCHIVED DUPLICATE'\)\)/u);
});

test('waiting account files are separate and show customer details instead of internal IDs', async () => {
  const waiting = { id: 'queue-private-id', source: 'xero', source_key: 'tenant-secret:invoice-secret', status: 'waiting_for_customer', identifiers: { contactName: 'Vince Tavete', invoiceNumber: 'INV-1640', reference: 'VZ OVERHAUL TYC767', totalCents: 2586000, currency: 'AUD', invoiceStatus: 'PAID' } };
  const client = { from(table) {
    const query = { select: () => query, in: () => query, is: () => query, not: () => query, order: () => query, limit: async () => ({ data: table === 'vault_import_queue' ? [waiting] : [], error: null }) };
    return query;
  } };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { snapshot, owner: false }, {
    '@/lib/performance-plus': { vaultClient: () => client, aud: cents => `AUD ${(cents / 100).toFixed(2)}` },
  });
  component.render();
  await new Promise(resolve => setTimeout(resolve, 20));
  component.render();
  assert.equal(component.find('Text', node => node.props.children === 'Vince Tavete'), undefined);
  component.select('Invoice queue', 'waiting');
  component.select('Awaiting customer or invoice', 'queue-private-id');
  assert(component.find('Text', node => node.props.children === 'Vince Tavete'));
  assert(component.find('Text', node => node.props.children === 'Xero invoice INV-1640'));
  assert(component.find('Text', node => JSON.stringify(node.props.children).includes('TYC767')));
  assert.equal(component.find('Text', node => JSON.stringify(node.props.children).includes('tenant-secret')), undefined);
  assert.equal(component.find('Text', node => node.props.children === 'Unpublished drafts'), undefined);
  assert.equal(component.find('Button', node => node.props.label === 'Match and import invoice'), undefined);
  component.press('Close');
  component.select('Invoice queue', 'review');
  assert.equal(component.find('Text', node => node.props.children === 'Vince Tavete'), undefined);
  assert(component.find('Text', node => node.props.children === 'Unpublished drafts'));
});

test('waiting account action only prefills an invite from one matching workshop name and registration', async () => {
  const invited = [];
  const waiting = { id: 'queue-private-id', source: 'xero', source_key: 'tenant-secret:invoice-secret', status: 'waiting_for_customer', identifiers: { contactName: 'Vince Tavete', invoiceNumber: 'INV-1640', reference: 'VZ OVERHAUL TYC767', totalCents: 2586000, currency: 'AUD', invoiceStatus: 'PAID' } };
  const client = { from(table) {
    const query = { select: () => query, in: () => query, is: () => query, not: () => query, order: () => query, limit: async () => ({ data: table === 'vault_import_queue' ? [waiting] : [], error: null }) };
    return query;
  } };
  const inviteSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-vince', display_name: 'Vince Tavete', email: 'VINCE@example.test', status: 'active' }],
    workshopVehicles: [{ id: 'vehicle-vince', workshop_contact_id: 'contact-vince', registration: 'TYC767', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { snapshot: inviteSnapshot, owner: true, onApproveAndInvite: email => invited.push(email) }, {
    '@/lib/performance-plus': { vaultClient: () => client, aud: cents => `AUD ${(cents / 100).toFixed(2)}` },
  });
  component.render();
  await new Promise(resolve => setTimeout(resolve, 20));
  component.render();
  component.select('Invoice queue', 'waiting');
  component.select('Awaiting customer or invoice', 'queue-private-id');
  assert(component.find('Text', node => node.children.join('') === 'Verified workshop contact: vince@example.test'));
  component.press('Approve and invite customer');
  assert.deepEqual(invited, ['vince@example.test']);
});

test('waiting account action uses the owner verified workshop link when Xero uses a business name', async () => {
  const invited = [];
  const waiting = { id: 'queue-private-id', source: 'xero', source_key: 'tenant-secret:invoice-secret', status: 'waiting_for_customer', identifiers: { xeroContactName: 'Mazztek Performance', contactName: 'MAREK ZAWADZKI', invoiceNumber: 'INV-1651', reference: 'RANGER SERVICE BSQ453', verifiedWorkshopContactId: 'contact-mazz', verifiedWorkshopVehicleId: 'vehicle-mazz' } };
  const client = { from(table) {
    const query = { select: () => query, in: () => query, is: () => query, not: () => query, order: () => query, limit: async () => ({ data: table === 'vault_import_queue' ? [waiting] : [], error: null }) };
    return query;
  } };
  const inviteSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-mazz', display_name: 'MAREK ZAWADZKI', email: 'MAZZ@example.test', status: 'active' }],
    workshopVehicles: [{ id: 'vehicle-mazz', workshop_contact_id: 'contact-mazz', registration: 'BSQ453', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { snapshot: inviteSnapshot, owner: true, onApproveAndInvite: email => invited.push(email) }, {
    '@/lib/performance-plus': { vaultClient: () => client, aud: () => 'AUD 0.00' },
  });
  component.render();
  await new Promise(resolve => setTimeout(resolve, 20));
  component.render();
  component.select('Invoice queue', 'waiting');
  component.select('Awaiting customer or invoice', 'queue-private-id');
  assert(component.find('Text', node => node.props.children === 'Mazztek Performance'));
  component.press('Approve and invite customer');
  assert.deepEqual(invited, ['mazz@example.test']);
});

test('waiting account action stays hidden when the registration does not match the workshop vehicle', async () => {
  const waiting = { id: 'queue-private-id', source: 'xero', source_key: 'tenant-secret:invoice-secret', status: 'waiting_for_customer', identifiers: { contactName: 'Vince Tavete', invoiceNumber: 'INV-1640', reference: 'VZ OVERHAUL WRONG1' } };
  const client = { from(table) {
    const query = { select: () => query, in: () => query, is: () => query, not: () => query, order: () => query, limit: async () => ({ data: table === 'vault_import_queue' ? [waiting] : [], error: null }) };
    return query;
  } };
  const inviteSnapshot = {
    ...snapshot,
    workshopContacts: [{ id: 'contact-vince', display_name: 'Vince Tavete', email: 'vince@example.test', status: 'active' }],
    workshopVehicles: [{ id: 'vehicle-vince', workshop_contact_id: 'contact-vince', registration: 'TYC767', status: 'active' }],
  };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { snapshot: inviteSnapshot, owner: true }, {
    '@/lib/performance-plus': { vaultClient: () => client, aud: () => 'AUD 0.00' },
  });
  component.render();
  await new Promise(resolve => setTimeout(resolve, 20));
  component.render();
  component.select('Invoice queue', 'waiting');
  component.select('Awaiting customer or invoice', 'queue-private-id');
  assert.equal(component.find('Button', node => node.props.label === 'Approve and invite customer'), undefined);
  assert(component.find('Text', node => node.children.join('').includes('No single workshop email matches')));
});

test('preview complimentary access explains customer-controlled trial without a staff grant action', () => {
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffPerformanceAccess', {
    snapshot, customerId: 'customer-a', previewMode: true,
  });
  component.render();
  assert.equal(component.count('Button'), 0);
  assert(component.find('Text', node => node.children.join('').includes('Customer account access cannot be changed here.')));
});

for (const [state, action, label] of [
  ['pending_staff_review', 'Approve date and request deposit', 'Preview only · Approve date and request deposit'],
  ['pending_staff_review', 'Suggest date only, no deposit', 'Preview only · Send date suggestion only'],
  ['pending_staff_review', 'Cancel request', 'Preview only · Confirm cancellation'],
  ['date_approved', 'Verify bank transfer', 'Preview only · Confirm bank transfer'],
]) {
  test(`preview booking action ${action} cannot send a decision or verify a payment`, () => {
    let operations = 0;
    const forbidden = () => { operations++; throw new Error('Preview changed a booking or payment'); };
    const component = mountComponent('staff-booking-review.tsx', 'StaffBookingReview', {
      booking: { id: 'example-booking', state, preferred_date: '2026-09-09', staff_note: '' }, onRefresh: () => {}, previewMode: true,
    }, {
      '@/lib/staff-portal': { reviewBookingRequest: forbidden, confirmBankTransferPayment: forbidden },
    });
    component.render();
    component.press(action);
    const input = component.find('Input');
    assert.equal(input.props.editable, true);
    input.props.onChangeText(action === 'Verify bank transfer' ? 'EXAMPLE-ONLY' : '10/09/2026');
    component.find('Pressable', node => node.props.accessibilityRole === 'checkbox').props.onPress();
    component.render();
    const submit = component.find('Button', node => node.props.label === label);
    assert.equal(submit.props.disabled, true);
    submit.props.onPress();
    assert.equal(operations, 0);
  });
}


test('invoice actions display one form at a time and preserve the selected identity when switching', () => {
  const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
    disabled: false, owner: true, snapshot,
    item: { id: 'queue-one', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { invoiceDate: '2026-10-27' } },
    onDone: async () => undefined,
  });
  component.render();
  assert.equal(component.count('Select'), 1);
  component.select('Choose action', 'match'); component.select('Customer', 'customer-a'); component.select('Vehicle', 'vehicle-a');
  component.press('I checked the Xero contact');
  component.select('Choose action', 'new_customer');
  assert.equal(component.find('Select', n => n.props.label === 'Customer'), undefined);
  assert(component.find('Field', n => n.props.label === 'Email'));
  component.select('Choose action', 'waiting');
  assert.equal(component.find('Field', n => n.props.label === 'Email'), undefined);
  assert(component.find('Select', n => n.props.label === 'Waiting customer'));
  component.select('Choose action', 'match');
  assert.equal(component.find('Select', n => n.props.label === 'Vehicle').props.value, 'vehicle-a');
  assert.equal(component.find('Button', n => n.props.label === 'Match and import invoice').props.disabled, true, 'Changing action resets confirmation');
});

for (const [previewMode, owner, disabled] of [[true,true,false],[false,false,false],[false,true,true]]) {
  test(`invoice mutation guards protect preview=${previewMode}, owner=${owner}, busy=${disabled}`, () => {
    let calls = 0;
    const forbidden = () => { calls++; throw Error('Unexpected mutation'); };
    const component = mountComponent('staff-vault-publisher.tsx', 'XeroImportReviewCard', {
      previewMode, owner, disabled, snapshot,
      item: { id: 'queue-preview', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { invoiceDate: '2026-10-27' } }, onDone: forbidden,
    }, { '@/lib/performance-plus': { vaultClient: forbidden }, '@/lib/supabase': { getSupabaseClient: forbidden } });
    component.render();
    if (!owner) { assert.equal(component.count('Select'), 0); return; }
    for (const action of ['waiting', 'new_customer', 'match', 'xero_only']) {
      component.select('Choose action', action);
      const submit = component.find('Button');
      assert.equal(submit.props.disabled, true);
      submit.props.onPress();
    }
    assert.equal(calls, 0);
  });
}

test('moving an invoice to awaiting leaves Needs action selected and does not send an invitation', async () => {
  const item = { id: 'queue-move', source: 'xero', status: 'needs_review', reason: 'verified_customer_link_required', identifiers: { contactName: 'Morgan Example', invoiceDate: '2026-10-27', invoiceNumber: 'DEMO-1', reference: 'DEMO42' } };
  let sent = 0, moved = 0;
  const data = { ...snapshot, workshopContacts: [{ id:'contact-demo', display_name:'Morgan Example', status:'active' }], workshopVehicles: [{ id:'vehicle-demo', workshop_contact_id:'contact-demo', registration:'DEMO42', status:'active' }] };
  const client = { from(table) { const q = { select:()=>q, in:()=>q, is:()=>q, not:()=>q, order:()=>q, limit:async()=>({data:table==='vault_import_queue'?[item]:[],error:null}) }; return q; },
    async rpc(name) { assert.equal(name,'save_xero_waiting_workspace'); item.status='waiting_for_customer'; moved++; return {}; } };
  const component = mountComponent('staff-vault-publisher.tsx','StaffVaultReview',{snapshot:data,owner:true,onApproveAndInvite:()=>sent++},{'@/lib/performance-plus':{vaultClient:()=>client,aud:()=>''}});
  component.render(); await new Promise(done=>setTimeout(done,15)); component.render();
  component.select('Customer or invoice','queue-move'); component.select('Choose action','waiting'); component.press('Move to awaiting account');
  await new Promise(done=>setTimeout(done,15)); component.render();
  assert.equal(moved,1); assert.equal(sent,0);
  assert.equal(component.find('Select',n=>n.props.label==='Invoice queue').props.value,'review');
  assert(component.find('Text',n=>n.children.join('').includes('No invitation was sent')));
  assert.equal(component.find('Button',n=>n.props.label==='Move to awaiting account'),undefined);
});

test('imported invoice review opens inside its own safe window and both close paths return to its queue', async () => {
  const item = { id: 'invoice-preview-safe', source: 'xero', status: 'imported', identifiers: {
    contactName: 'Morgan Example', invoiceNumber: 'DEMO-100', invoiceDate: '2026-10-29', totalCents: 12000,
  } };
  const client = { from(table) { const q = { select: () => q, in: () => q, is: () => q,
    not: () => q, order: () => q, limit: async () => ({ data: table === 'vault_import_queue' ? [item] : [], error: null }) }; return q; } };
  const component = mountComponent('staff-vault-publisher.tsx', 'StaffVaultReview', { snapshot, owner: false }, {
    '@/lib/performance-plus': { vaultClient: () => client, aud: () => 'AUD 120.00' },
  });
  component.render(); await new Promise(done => setTimeout(done, 20)); component.render();
  component.select('Invoice queue', 'imported');
  for (const closeWithBack of [false, true]) {
    component.select('Customer or invoice', item.id);
    assert.equal(component.count('SafeAreaProvider'), 1);
    assert.deepEqual(Array.from(component.find('SafeAreaView').props.edges), ['top', 'right', 'bottom', 'left']);
    assert.equal(component.find('Button', n => n.props.label === 'Close').props.disabled, false);
    if (closeWithBack) { component.find('Modal').props.onRequestClose(); component.render(); }
    else component.press('Close');
    assert.equal(component.count('Modal'), 0);
    assert.equal(component.find('Select', n => n.props.label === 'Invoice queue').props.value, 'imported');
  }
});

test('portal dropdown closes with its button, selects once, and clears search when reopened', () => {
  const changes = [];
  const component = mountComponent('staff-scroll-select.tsx', 'StaffScrollSelect', {
    label: 'Invoice queue', value: 'review', searchable: true,
    options: [{ label: 'Needs action', value: 'review' }, { label: 'Awaiting account', value: 'waiting' }],
    onChange: value => changes.push(value),
  });
  const open = () => { component.find('Pressable', n => n.props.accessibilityLabel?.startsWith('Invoice queue.')).props.onPress(); component.render(); };
  component.render(); open();
  assert.equal(component.count('SafeAreaProvider'), 1);
  assert.equal(component.find('KeyboardAvoidingView').props.behavior, 'padding');
  component.find('TextInput').props.onChangeText('Awaiting'); component.render();
  assert.equal(component.count('Pressable') - 2, 1);
  component.find('Pressable', n => n.props.accessibilityLabel === 'Close Invoice queue').props.onPress(); component.render();
  assert.equal(component.count('Modal'), 0);
  open(); assert.equal(component.find('TextInput').props.value, '');
  component.press('Awaiting account');
  assert.deepEqual(changes, ['waiting']);
  assert.equal(component.count('Modal'), 0);
});

const saleRow = { id: 'listing-demo', title: 'Fictional Sedan', registration: 'DEMO01', asking_price_cents: 1200000, kilometres: 100, transmission: 'Automatic', summary: 'Fictional test listing', highlights: ['Owner approved'], status: 'published' };
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
test('existing listing opens media editor and an upload locks close and listing actions', async () => {
 const component=mountComponent('staff-car-sales-manager.tsx','StaffCarSalesManager',{}, {
 '@/components/car-listing-media-panel':{CarListingMediaPanel:'MediaPanel'},
 '@/lib/customer-cars-for-sale':{loadStaffCustomerCarListings:async()=>[saleRow],formatAud:()=>'',formatKilometres:()=>''},
 });component.render();await settle();component.render();
 component.find('Pressable',n=>n.props.accessibilityLabel==='Open Fictional Sedan').props.onPress();component.render();
 const panel=component.find('MediaPanel');assert.equal(panel.props.listingId,saleRow.id);assert.equal(panel.props.staff,true);
 panel.props.onBusyChange(true);component.render();
 assert.equal(component.find('Pressable',n=>n.props.accessibilityLabel==='Close listing form').props.disabled,true);
 assert.equal(component.find('Button',n=>n.props.label==='Mark sold').props.disabled,true);
});
test('saving a new private draft keeps its media editor open without publishing or notification',async()=>{
 let published;const draft={...saleRow,status:'draft'};
 const component=mountComponent('staff-car-sales-manager.tsx','StaffCarSalesManager',{}, {
 '@/components/car-listing-media-panel':{CarListingMediaPanel:'MediaPanel'},
 '@/lib/customer-cars-for-sale':{loadStaffCustomerCarListings:async()=>[draft],createCustomerCarListing:async(data,publish)=>{published=publish;return draft;},formatAud:()=>'',formatKilometres:()=>''},
 });component.render();await settle();component.render();component.press('Create car listing');component.press('Save private draft');await settle();component.render();
 assert.equal(published,false);assert.equal(component.find('MediaPanel').props.listingId,draft.id);
 assert(component.find('Button',n=>n.props.label==='Publish and notify customers'));
});
function mediaPanel(staff=true,preview=false,options={}) {
 const calls=[];const photo={id:'photo-a',listing_id:'listing-demo',kind:'photo',state:'ready',is_cover:true,filename:'car.jpg',size_bytes:100};
 const media=options.empty?[]:[photo,...(options.twoPhotos?[{...photo,id:'photo-b',filename:'second.jpg',is_cover:false}]:[]),{...photo,id:'video-a',kind:'video',filename:'car.mp4',is_cover:false},{...photo,id:'file-a',kind:'file',filename:'sale.pdf',is_cover:false}];
 const component=mountComponent('car-listing-media-panel.tsx','CarListingMediaPanel',{listingId:'listing-demo',staff,preview},{
 'react-native':{View:'View',Text:'Text',Pressable:'Pressable',ScrollView:'ScrollView',Image:'Image',Modal:'Modal',ActivityIndicator:'ActivityIndicator',StyleSheet:{create:s=>s},Linking:{openURL:async url=>calls.push(['open',url])}},
 'expo-image-picker':{VideoExportPreset:{Passthrough:0},launchImageLibraryAsync:async opts=>{calls.push(['picker',opts.mediaTypes[0],opts]);return{canceled:options.cancel??false,assets:[{uri:'image',fileName:'car.jpg'}]};}},
 'expo-document-picker':{getDocumentAsync:async()=>{calls.push(['picker','files']);return{canceled:false,assets:[{uri:'pdf',name:'sale.pdf',lastModified:0}]};}},
 '@/lib/car-listing-media':{loadCarListingMedia:async()=>{calls.push(['load']);return media;},carListingMediaUrl:async item=>'https://example.test/'+item.id,
 uploadCarListingMedia:async(id,files)=>{calls.push(['upload',id,files.length]);return options.uploadResult?.(files,calls.filter(c=>c[0]==='upload').length)??{uploaded:files.length,skipped:0,completed:[{...photo,id:'uploaded-photo'}],failed:[],errors:[]};},carMediaError:()=>'',
 removeCarListingMedia:async(id,media)=>calls.push(['remove',id,media]),setCarListingCover:async(id,media)=>{calls.push(['cover',id,media]);if(options.failCover)throw Error('Network');}},
 });return{component,calls};
}
test('media panel requires sharing confirmation for all pickers and exposes a safe photo close',async()=>{
 for(const label of ['Add photos','Add videos','Add files','Change cover photo']){
 const {component,calls}=mediaPanel();component.render();await settle();component.render();
 assert.equal(component.find('Button',n=>n.props.label===label).props.disabled,true);
 component.find('Pressable',n=>n.props.accessibilityRole==='checkbox').props.onPress();component.render();component.press(label);await settle();component.render();
 assert.equal(calls.filter(c=>c[0]==='upload').length,1);assert.equal(calls.find(c=>c[0]==='upload')[1],'listing-demo');
 }
 const {component}=mediaPanel();component.render();await settle();component.render();
 component.find('Pressable',n=>n.props.accessibilityLabel==='View photo 1 of 1').props.onPress();await settle();component.render();
 assert.equal(component.count('SafeAreaProvider'),1);assert(component.find('Button',n=>n.props.label==='Close photo'));component.press('Close photo');assert.equal(component.count('Modal'),0);
});

test('empty listing exposes a single photo cover picker and saves the uploaded cover immediately',async()=>{
 const {component,calls}=mediaPanel(true,false,{empty:true});component.render();await settle();component.render();
 assert.equal(component.find('Button',n=>n.props.label==='Add cover photo').props.disabled,true);
 component.find('Pressable',n=>n.props.accessibilityRole==='checkbox').props.onPress();component.render();component.press('Add cover photo');await settle();component.render();
 const options=calls.find(c=>c[0]==='picker')[2];assert.equal(options.mediaTypes[0],'images');assert.equal(options.allowsMultipleSelection,false);assert.equal(options.selectionLimit,1);
 assert.deepEqual(calls.filter(c=>c[0]==='cover'),[['cover','listing-demo','uploaded-photo']]);
 assert(component.find('Text',n=>n.children.join('').includes('Cover photo saved.')));
});

test('an existing photo can become the cover without another upload or picker',async()=>{
 const {component,calls}=mediaPanel(true,false,{twoPhotos:true});component.render();await settle();component.render();
 component.find('Pressable',n=>n.props.accessibilityLabel==='Next listing photo').props.onPress();component.render();
 component.press('Use this as cover photo');await settle();component.render();
 assert.deepEqual(calls.filter(c=>c[0]==='cover'),[['cover','listing-demo','photo-b']]);assert.equal(calls.some(c=>c[0]==='upload'||c[0]==='picker'),false);
});

test('cancelled cover selection changes nothing and a failed cover update retains the saved upload',async()=>{
 for(const options of [{cancel:true},{failCover:true}]){
 const {component,calls}=mediaPanel(true,false,options);component.render();await settle();component.render();
 component.find('Pressable',n=>n.props.accessibilityRole==='checkbox').props.onPress();component.render();component.press('Change cover photo');await settle();component.render();
 assert.equal(calls.filter(c=>c[0]==='upload').length,options.cancel?0:1);
 if(options.cancel)assert.equal(calls.some(c=>c[0]==='cover'),false);
 else assert(component.find('Text',n=>n.children.join('').includes('Photo saved. The cover could not be changed.')));
 }
});

test('retrying a failed cover upload preserves its cover intent and does not require saving listing text',async()=>{
 const {component,calls}=mediaPanel(true,false,{uploadResult:(files,attempt)=>attempt===1?{uploaded:0,skipped:0,completed:[],failed:files,errors:['Preparing the file: retry']}:{uploaded:0,skipped:1,completed:[{id:'existing-photo'}],failed:[],errors:[]}});
 component.render();await settle();component.render();component.find('Pressable',n=>n.props.accessibilityRole==='checkbox').props.onPress();component.render();
 component.press('Change cover photo');await settle();component.render();component.press('Retry 1 unfinished uploads');await settle();component.render();
 assert.equal(calls.filter(c=>c[0]==='picker').length,1);assert.equal(calls.filter(c=>c[0]==='upload').length,2);
 assert.deepEqual(calls.filter(c=>c[0]==='cover'),[['cover','listing-demo','existing-photo']]);
});
test('customers can open a listing video and file but cannot see upload controls, preview fetches nothing',async()=>{
 const {component,calls}=mediaPanel(false);component.render();await settle();component.render();
 assert.equal(component.find('Button',n=>n.props.label==='Add photos'),undefined);
 component.find('Pressable',n=>n.props.accessibilityLabel==='Play video car.mp4').props.onPress();await settle();
 component.find('Pressable',n=>n.props.accessibilityLabel==='Open file sale.pdf').props.onPress();await settle();
 assert.equal(calls.filter(c=>c[0]==='open').length,2);
 const preview=mediaPanel(false,true);preview.component.render();await settle();assert.equal(preview.calls.length,0);
});
