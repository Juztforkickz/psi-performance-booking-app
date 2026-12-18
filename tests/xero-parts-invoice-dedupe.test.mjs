import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import * as dedupe from '../supabase/functions/_shared/xero-invoice-dedupe.ts';
import * as registration from '../supabase/functions/_shared/xero-invoice-registration.ts';
import { xeroInvoiceDate } from '../supabase/functions/_shared/xero-invoice-date.ts';

const ts = createRequire(import.meta.url)('../mobile/node_modules/typescript');
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const source = readFileSync(new URL('../supabase/functions/process-xero-imports/index.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const record = (changes = {}) => ({ id: id(6), customer_id: id(11), vehicle_id: id(12), job_id: id(5),
  title: 'Invoice INV-TEST42', kind: 'invoice', source: 'staff', currency: 'AUD', occurred_on: '2026-10-26',
  published_at: '2026-11-30T00:00:00Z', created_at: '2026-11-30T00:00:00Z', invoice_canonical_id: null, ...changes });
const asset = (changes = {}) => ({ id: id(7), record_id: id(6), customer_id: id(11), vehicle_id: id(12),
  mime_type: 'application/pdf', ready: true, ...changes });

function host({ records = [record()], assets = [asset()], linked = true, vehicle = true, active = true,
  queuedRecord = null, limitRows = false, invoiceChanges = {}, lookupError = null } = {}) {
  const invoice = { InvoiceID: id(3), Type: 'ACCREC', Status: 'PAID', CurrencyCode: 'AUD', SentToContact: true,
    InvoiceNumber: 'INV-TEST42', DateString: '2026-11-12', Reference: 'PARTS', Total: 263.50,
    AmountPaid: 263.50, AmountDue: 0, Contact: { ContactID: id(4), Name: 'Fixture Customer' }, ...invoiceChanges };
  const q = { id: id(1), source_key: `${id(2)}:${id(3)}`, status: 'processing', job_id: null,
    record_id: queuedRecord, attempt_count: 4, reason: 'Owner verified parts sale', xero_sync_revision: 10,
    xero_sync_lease: id(10), xero_sync_previous_status: 'failed', identifiers: {
      tenantId: id(2), invoiceId: id(3), contactId: id(4), partsOnly: true,
      partsOnlyCustomerId: id(11), partsOnlyVehicleId: id(12), partsOnlyConfirmedBy: id(9),
      partsOnlyConfirmedAt: '2026-12-08T05:35:29Z',
    } };
  const writes = [], queries = [], completions = [], background = [];
  const original = JSON.stringify({ records, assets });
  let pdfReads = 0, handler;
  const admin = {
    from(table) {
      const rows = table === 'vault_records' ? records : table === 'vault_assets' ? assets : table === 'invoices' ? [] :
        table === 'customer_profiles' ? active ? [{ user_id: id(11), account_state: 'active' }] : [] :
        table === 'customer_vehicles' ? vehicle ? [{ id: id(12), customer_id: id(11), archived_at: null }] : [] : null;
      assert.ok(rows, `Unexpected table access: ${table}`);
      const filters = [];
      let maximum = Infinity;
      const run = () => {
        queries.push({ table, filters });
        const data = rows.filter(r => filters.every(f => f(r))).slice(0, maximum);
        return { data, error: lookupError === table ? { message: 'Fixture lookup failure' } : null };
      };
      const b = {
        select() { return b; },
        eq(k, v) { filters.push(r => r[k] === v); return b; },
        is(k, v) { filters.push(r => r[k] === v); return b; },
        in(k, v) { filters.push(r => v.includes(r[k])); return b; },
        not(k, op, v) { assert.equal(op, 'is'); filters.push(r => r[k] !== v); return b; },
        order() { return b; },
        limit(n) { maximum = limitRows && table === 'vault_records' ? 501 : n; return b; },
        async maybeSingle() { const result = run(); return { ...result, data: result.data[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
      };
      return b;
    },
    async rpc(name, args) {
      if (name === 'claim_xero_invoice_sync') { assert.equal(args.p_queue_id, q.id); return { data: [q] }; }
      if (name === 'xero_customer_link_context') return { data: linked ? {
        tenant_id: id(2), contact_id: id(4), customer_id: id(11), verified_by: id(9), verified_at: '2026-10-01T00:00:00Z',
      } : null };
      assert.equal(name, 'finish_xero_invoice_sync');
      assert.equal(args.p_id, q.id); assert.equal(args.p_lease, q.xero_sync_lease); assert.equal(args.p_revision, 10);
      writes.push(args.p_values); return { data: true };
    },
  };
  const modules = {
    'jsr:@supabase/functions-js/edge-runtime.d.ts': {},
    'npm:@supabase/supabase-js@2.112.3': { createClient: () => admin },
    '../_shared/xero-invoice-dedupe.ts': dedupe,
    '../_shared/xero-invoice-registration.ts': registration,
    '../_shared/xero-invoice-date.ts': { xeroInvoiceDate },
    '../_shared/xero-invoice-fetch.ts': { xeroInvoiceReader: () => ({ invoice: async () => invoice,
      pdf: async () => { pdfReads++; throw Error('Must not replace or download the published PDF'); } }) },
  };
  const context = { exports: {}, Request, Response, Date, URL, console,
    require: name => modules[name] ?? {},
    Deno: { env: { get: name => ({ SUPABASE_URL: 'https://fixture.invalid', SUPABASE_ANON_KEY: 'fixture-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-service' })[name] ?? '' }, serve: f => { handler = f; } },
    EdgeRuntime: { waitUntil: p => background.push(p) },
    completions,
    fetch() { throw Error('Targeted repair must not trigger a general queue drain'); },
  };
  vm.runInNewContext(code + `
    refreshedAccess=async()=>({accessToken:'fixture',ownerId:'${id(9)}'});
    syncServiceCompletionCandidate=async(...args)=>{completions.push(args.slice(1));};
    alertOwnerForReview=async()=>{};
    exports.run=importInvoice;
    exports.find=findPublishedWorkshopInvoice;
  `, context);
  const run = () => context.exports.run(admin, q);
  const viaHandler = async () => {
    const response = await handler(new Request('https://fixture.invalid', { method: 'POST',
      headers: { Authorization: 'Bearer fixture-service', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'process_queue', queueId: q.id, limit: 1 }) }));
    return response.json();
  };
  return { run, viaHandler, writes, queries, completions, background, q,
    pdfReads: () => pdfReads, unchanged: () => assert.equal(JSON.stringify({ records, assets }), original) };
}

test('failed parts import reuses a protected PC invoice across visit dates without changing its history', async () => {
  const h = host();
  const result = await h.run();
  assert.equal(result.status, 'imported'); assert.equal(result.recordId, id(6)); assert.equal(result.duplicate, true);
  assert.equal(h.writes[0].record_id, id(6)); assert.equal(h.writes[0].job_id, id(5));
  assert.equal(h.writes[0].identifiers.partsOnly, true); assert.equal(h.writes[0].last_error_code, null);
  assert.equal(h.pdfReads(), 0); assert.equal(h.completions.length, 0); h.unchanged();
});

test('repeat confirmation and later webhook refresh reuse the same record, asset and attribution', async () => {
  const h = host();
  await h.run(); Object.assign(h.q, { job_id: id(5), record_id: id(6), xero_sync_previous_status: 'imported' });
  await h.run(); await h.run();
  assert.deepEqual(h.writes.map(w => w.record_id), [id(6), id(6), id(6)]);
  assert.equal(h.completions.length, 0); assert.equal(h.pdfReads(), 0); h.unchanged();
});

test('parts title and a jobless Xero publication are recognised without creating a visit', async () => {
  const h = host({ records: [record({ title: 'Parts-only invoice INV-TEST42', job_id: null, source: 'xero' })] });
  assert.equal((await h.run()).duplicate, true); assert.equal(h.writes[0].job_id, null);
  assert.equal(h.completions.length, 0); assert.equal(h.pdfReads(), 0);
});

test('the canonical root is retained even when the same invoice has additional grouped files', async () => {
  const h = host({ records: [record(), record({ id: id(50), invoice_canonical_id: id(6) })] });
  assert.equal((await h.run()).recordId, id(6)); h.unchanged();
});

for (const [label, changes] of [
  ['another customer', { customer_id: id(98) }], ['another vehicle', { vehicle_id: id(99) }],
  ['an unpublished draft', { published_at: null }], ['customer supplied history', { source: 'customer_entry' }],
  ['a different invoice', { title: 'Invoice INV-OTHER' }], ['a different currency', { currency: 'OTHER' }], ['a noninvoice record', { kind: 'media' }],
]) {
  test(`cannot reuse ${label} as the published invoice`, async () => {
    const h = host({ records: [record(changes)] });
    await assert.rejects(h.run(), /published PDF/); assert.equal(h.writes.length, 0); h.unchanged();
  });
}

for (const [label, options, expected] of [
  ['ambiguous roots', { records: [record(), record({ id: id(50) })] }, 'ambiguous'],
  ['missing PDF', { assets: [] }, 'pdf'],
  ['unready PDF', { assets: [asset({ ready: false })] }, 'pdf'],
  ['wrong owner PDF', { assets: [asset({ customer_id: id(99) })] }, 'pdf'],
  ['wrong vehicle PDF', { assets: [asset({ vehicle_id: id(99) })] }, 'pdf'],
  ['nonPDF asset', { assets: [asset({ mime_type: 'image/jpeg' })] }, 'pdf'],
  ['bounded lookup overflow', { records: Array.from({ length: 501 }, (_, i) => record({ id: id(100 + i) })) }, 'lookup_limit'],
]) {
  test(`${label} stays in review without attempting another publication`, async () => {
    const h = host(options); const result = await h.viaHandler();
    assert.match(result.results[0].errorCode, new RegExp(`xero_published_invoice_${expected}_requires_review`));
    assert.equal(h.writes[0].status, 'needs_review'); assert.equal(h.writes[0].last_error_code, result.results[0].errorCode);
    assert.equal(h.pdfReads(), 0); assert.equal(h.completions.length, 0); h.unchanged();
  });
}

for (const options of [{ linked: false }, { vehicle: false }, { active: false }]) {
  test(`fresh verified customer and vehicle checks precede dedupe: ${JSON.stringify(options)}`, async () => {
    const h = host(options); await assert.rejects(h.run(), /xero_parts_only_/);
    assert.equal(h.writes.length, 0); assert.equal(h.pdfReads(), 0);
    assert.equal(h.queries.some(q => q.table === 'vault_records'), false);
  });
}

test('a conflicting saved record cannot be silently rebound', async () => {
  const h = host({ queuedRecord: id(99) }); await assert.rejects(h.run(), /xero_saved_record_target_mismatch/);
  assert.equal(h.writes.length, 0); assert.equal(h.pdfReads(), 0); h.unchanged();
});

test('a failed asset lookup stays retryable without inventing a second PDF', async () => {
  const h = host({ lookupError: 'vault_assets' }); await assert.rejects(h.run(), /workshop_invoice_asset_lookup_failed/);
  assert.equal(h.writes.length, 0); assert.equal(h.pdfReads(), 0);
});

test('targeted queue retry does not drain any other customer imports', async () => {
  const h = host(); const result = await h.viaHandler();
  assert.equal(result.processed, 1); assert.equal(result.results[0].status, 'imported');
  assert.equal(h.background.length, 0); h.unchanged();
});

test('parts prefix normalisation retains exact invoice boundaries', () => {
  assert.equal(dedupe.invoiceIdentity('Parts-only invoice INV-TEST42'), 'INVTEST42');
  assert.notEqual(dedupe.invoiceIdentity('Invoice INV-TEST420'), dedupe.invoiceIdentity('INV-TEST42'));
});
