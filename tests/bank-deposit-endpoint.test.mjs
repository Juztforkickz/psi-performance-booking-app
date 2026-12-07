import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import * as policy from '../supabase/functions/_shared/xero-deposit-policy.ts';

const require = createRequire(new URL('../mobile/package.json', import.meta.url));
const ts = require('typescript');
const id = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const environment = {
  SUPABASE_URL: 'https://fixture.invalid', SUPABASE_ANON_KEY: 'fixture-anon',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service', XERO_TENANT_ID: 'e0ed54cc-662b-4e45-9fdd-7de6b2d333cf',
};
const runtime = {
  env: name => environment[name] ?? '', cors: {},
  uuid: value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
  json: (body, status = 200) => Response.json(body, { status }),
};

async function loadEndpoint(file, imports, fetch) {
  let handler;
  const source = await fs.readFile(new URL(`../supabase/functions/${file}/index.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  vm.runInNewContext(compiled, {
    exports: {}, require: path => {
      if (path.startsWith('jsr:')) return {};
      if (!(path in imports)) throw Error(`Unexpected fixture import: ${path}`);
      return imports[path];
    },
    Deno: { env: { get: name => environment[name] }, serve: callback => { handler = callback; } },
    Request, Response, Headers, URL, AbortSignal, Error, fetch,
  }, { filename: `${file}/index.ts`, timeout: 5000 });
  assert.equal(typeof handler, 'function');
  return handler;
}

const request = (body, token = 'fixture-user') => new Request('https://fixture.invalid/handler', {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

async function confirmationFixture(options = {}) {
  const calls = [], integrations = [];
  const userId = id(1), bookingId = id(2);
  const user = {
    auth: {
      getUser: async () => ({ data: { user: options.invalidSession ? null : { id: userId } } }),
      getClaims: async () => ({ data: { claims: { sub: options.claimSub ?? userId, aal: options.aal ?? 'aal2' } } }),
    },
    from: () => ({ select() { return this; }, eq() { return this; },
      maybeSingle: async () => ({ data: options.noStaff ? null : { id: id(3), status: 'active' } }) }),
  };
  const admin = { rpc: async (name, args) => {
    calls.push({ name, args: JSON.parse(JSON.stringify(args)) });
    return options.rpcError ? { error: { message: options.rpcError } } : {
      data: { bookingId, confirmed: true, receiptId: id(4), xeroStatus: 'pending' },
    };
  } };
  const handler = await loadEndpoint('confirm-bank-transfer', {
    'npm:@supabase/supabase-js@2.112.3': { createClient: (_url, key) => key === environment.SUPABASE_SERVICE_ROLE_KEY ? admin : user },
  }, async (url, init) => {
    integrations.push({ url, body: JSON.parse(init.body) });
    return new Response('{}', { status: options.integrationStatus ?? 200 });
  });
  return { handler, calls, integrations, userId, bookingId, body: {
    bookingId, transactionReference: 'osko-test-100', receivedDate: '2026-12-04', statementLineId: id(5),
  } };
}

test('the real confirmation endpoint trusts verified staff identity and keeps the Calendar worker call', async () => {
  const f = await confirmationFixture();
  const response = await f.handler(request({ ...f.body, verifiedBy: id(99), amountCents: 1 }));
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'confirm_verified_bank_deposit', args: {
    p_booking_id: f.bookingId, p_transaction_reference: 'OSKO-TEST-100', p_verified_by: f.userId,
    p_received_date: '2026-12-04', p_statement_line_id: id(5),
  } }]);
  assert.deepEqual(f.integrations, [{ url: 'https://fixture.invalid/functions/v1/process-booking-integrations',
    body: { bookingId: f.bookingId, limit: 10 } }]);
  assert.equal((await response.json()).xeroStatus, 'pending');
});

test('customers, AAL1 sessions and mismatched claims cannot confirm or queue a deposit', async () => {
  for (const options of [{ noStaff: true }, { aal: 'aal1' }, { claimSub: id(99) }, { invalidSession: true }]) {
    const f = await confirmationFixture(options);
    const response = await f.handler(request(f.body));
    assert.equal(response.status, options.invalidSession ? 401 : 403);
    assert.equal(f.calls.length, 0); assert.equal(f.integrations.length, 0);
  }
});

test('invalid receipt evidence is rejected before the transactional confirmation', async () => {
  for (const change of [{ transactionReference: 'x' }, { receivedDate: '04/12/2026' }, { statementLineId: 'unverified-line' }]) {
    const f = await confirmationFixture();
    assert.equal((await f.handler(request({ ...f.body, ...change }))).status, 400);
    assert.equal(f.calls.length, 0); assert.equal(f.integrations.length, 0);
  }
});

test('a failed payment confirmation cannot create a Calendar entry or accounting request', async () => {
  const f = await confirmationFixture({ rpcError: 'bank_receipt_already_used_requires_review' });
  const response = await f.handler(request(f.body));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'bank_receipt_already_used_requires_review');
  assert.equal(f.integrations.length, 0);
});

test('the unchanged staff request queues safely without inventing a receipt date', async () => {
  const f = await confirmationFixture();
  assert.equal((await f.handler(request({ bookingId: f.bookingId, transactionReference: 'OSKO-TEST-100' }))).status, 200);
  assert.equal(f.calls[0].args.p_received_date, null);
  assert.equal(f.calls[0].args.p_statement_line_id, null);
});

test('Calendar failure retains the already confirmed result and its existing retry response', async () => {
  const f = await confirmationFixture({ integrationStatus: 503 });
  const response = await f.handler(request(f.body));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'booking_integrations_pending', bookingId: f.bookingId, confirmed: true });
  assert.equal(f.calls.length, 1); assert.equal(f.integrations.length, 1);
});

async function workerFixture() {
  const processed = [], claimed = [], requests = [];
  const rows = [id(10), id(11)].map(payment_attempt_id => ({ payment_attempt_id, lease_token: id(12), bank_receipt_id: id(13), status: 'pending' }));
  const configuration = { enabled: true, bank_transfer_enabled: true, bank_transfer_account_id: id(15),
    bank_transfer_income_code: '200', bank_transfer_tax_type: 'OUTPUT' };
  class Query {
    constructor(table) { this.table = table; this.filters = []; }
    select() { return this; }
    eq(field, value) { this.filters.push([field, value]); return this; }
    in() { return this; } lte() { return this; } order() { return this; }
    limit(value) { this.maximum = value; return this; }
    update(values) { this.values = values; return this; }
    async single() { return { data: configuration }; }
    then(resolve, reject) {
      if (this.table !== 'booking_xero_deposit_sync') throw Error(`Unexpected fixture table ${this.table}`);
      const selected = rows.filter(row => this.filters.every(([field, value]) => row[field] === value));
      if (this.values) selected.forEach(row => Object.assign(row, this.values));
      return Promise.resolve({ data: selected.slice(0, this.maximum ?? selected.length).map(row => ({ ...row })) }).then(resolve, reject);
    }
  }
  const admin = { from: table => new Query(table), rpc: async (name, args) => {
    if (name === 'claim_xero_refresh') return { data: { lock_token: id(20), sealed_tokens: 'fixture', revision: 1 } };
    if (name === 'commit_xero_refresh') return { data: true };
    if (name === 'claim_booking_xero_deposit') {
      claimed.push(args.p_id); return { data: { ...rows.find(row => row.payment_attempt_id === args.p_id) } };
    }
    throw Error(`Unexpected fixture RPC ${name}`);
  } };
  const scope = [...policy.depositScopes, 'accounting.contacts'].join(' ');
  const handler = await loadEndpoint('process-booking-xero-deposits', {
    'npm:@supabase/supabase-js@2.112.3': { createClient: () => admin },
    '../_shared/xero-runtime.ts': runtime,
    '../_shared/xero-token-crypto.ts': { openXeroTokens: async () => ({ refresh_token: 'fixture', scope }), sealXeroTokens: async () => 'fixture' },
    '../_shared/xero-token-refresh.ts': { parseXeroTokenSet: value => value,
      requestXeroTokenRefresh: async () => ({ access_token: 'fixture', scope }) },
    '../_shared/xero-deposit-policy.ts': policy,
    '../_shared/xero-invoice-date.ts': { xeroInvoiceDate: () => '2026-12-04' },
    '../_shared/xero-bank-deposit-store.ts': { bankDepositStore: (_admin, _row, save) => ({ save }) },
    '../_shared/xero-bank-deposit.ts': { processVerifiedBankDeposit: async (_api, store, row, config) => {
      processed.push({ id: row.payment_attempt_id, enabled: config.enabled, contactWritesAllowed: config.contactWritesAllowed });
      await store.save({ status: 'waiting_invoice' });
    } },
  }, async (url, init) => {
    requests.push({ url, method: init.method });
    if (url.endsWith('/Accounts')) return Response.json({ Accounts: [
      { AccountID: '7394dff2-8bec-4937-8c53-c8b86a50fbd5', Type: 'BANK', Status: 'ACTIVE', CurrencyCode: 'AUD' },
      { Code: '514', Type: 'EXPENSE', Status: 'ACTIVE', TaxType: 'BASEXCLUDED' },
      { Code: '200', Type: 'REVENUE', Status: 'ACTIVE', TaxType: 'OUTPUT' },
    ] });
    if (url.endsWith('/Contacts/7775d1d0-8593-4f87-855b-a35765300c11')) return Response.json({ Contacts: [{ Name: 'Stripe', ContactStatus: 'ACTIVE' }] });
    throw Error(`Unexpected fixture API ${url}`);
  });
  return { handler, processed, claimed, requests, rows };
}

test('the real worker can target one payment attempt without processing another deposit', async () => {
  const f = await workerFixture();
  const response = await f.handler(request({ action: 'process_queue', paymentAttemptId: id(11) }, 'fixture-service'));
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(f.claimed, [id(11)]);
  assert.deepEqual(f.processed, [{ id: id(11), enabled: true, contactWritesAllowed: true }]);
  assert.equal(f.rows[0].status, 'pending'); assert.equal(f.rows[1].status, 'waiting_invoice');
  assert.ok(f.requests.every(call => call.method === 'GET'));
});

test('an invalid or misplaced target is rejected before any provider or queue action', async () => {
  const f = await workerFixture();
  for (const body of [{ action: 'process_queue', paymentAttemptId: 'invalid' }, { action: 'enable', paymentAttemptId: id(11) }]) {
    assert.equal((await f.handler(request(body, 'fixture-service'))).status, 400);
  }
  assert.equal(f.claimed.length, 0); assert.equal(f.requests.length, 0);
});

test('the default worker remains limited to its existing single due attempt', async () => {
  const f = await workerFixture();
  const response = await f.handler(request({ action: 'process_queue' }, 'fixture-service'));
  assert.equal(response.status, 200, await response.clone().text()); assert.deepEqual(f.claimed, [id(10)]);
});
