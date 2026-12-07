import fs from 'node:fs/promises';
import { processVerifiedBankDeposit, bankDepositReference } from '../../supabase/functions/_shared/xero-bank-deposit.ts';
import { selectBookingInvoice } from '../../supabase/functions/_shared/xero-deposit-policy.ts';
const { PGlite } = await import(process.env.PSI_PGLITE_MODULE ?? '@electric-sql/pglite');
export const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const migrationUrl = new URL('../../supabase/migrations/20261207021533_bank_transfer_xero_prepayments.sql', import.meta.url);
const read = name => fs.readFile(new URL('../../supabase/migrations/' + name, import.meta.url), 'utf8');

export async function bankHarness(overrides = {}) {
  const fixture = { bookingId: id(1), customerId: id(2), vehicleId: id(3), attemptId: id(4),
    staffId: id(5), contactId: id(6), bankId: id(7), tenantId: id(8), jobId: id(9),
    registration: 'QA100', firstName: 'Example', lastName: 'Customer', email: 'example@example.test',
    bookingReference: 'PSI-EXAMPLE100', reference: 'OSKO-TEST-100', receivedDate: '2026-12-04', ...overrides };
  const f = fixture, db = new PGlite();
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema private;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create table public.customer_profiles(user_id uuid primary key references auth.users(id),email text,first_name text,last_name text,mobile text,account_state text);
    create table public.staff_members(id uuid default gen_random_uuid(),user_id uuid,status text,role text);
    create table public.customer_vehicles(id uuid primary key,customer_id uuid,registration text,archived_at timestamptz);
    create table public.booking_requests(id uuid primary key,customer_id uuid,vehicle_id uuid,booking_type text,state text,
      deposit_amount_cents integer,currency text default 'AUD');
    create table public.booking_payment_attempts(id uuid primary key,booking_request_id uuid,customer_id uuid,
      payment_method text default 'bank_transfer',provider text,state text,amount_cents integer,currency text default 'AUD',
      bank_reference text,provider_payment_id text,provider_receipt_url text,paid_at timestamptz,created_at timestamptz default now());
    create table public.booking_payment_events(id uuid default gen_random_uuid(),payment_attempt_id uuid,booking_request_id uuid,
      customer_id uuid,provider text,provider_event_id text,event_type text,amount_cents integer,currency text,payload_hash text,
      unique(provider,provider_event_id));
    create table public.workshop_jobs(id uuid primary key,booking_request_id uuid unique,customer_id uuid,vehicle_id uuid,reference text);
    create table private.xero_customer_links(tenant_id uuid,contact_id uuid,customer_id uuid,verified_by uuid,verified_at timestamptz default now(),primary key(tenant_id,contact_id));
    create table calendar_fixture(booking_id uuid primary key,confirmation_updates integer default 1);
    create function private.fixture_booking_confirmation() returns trigger language plpgsql as $$ begin
      if new.state='confirmed' and old.state is distinct from 'confirmed' then
        insert into public.calendar_fixture as current_event(booking_id) values(new.id) on conflict(booking_id) do update set confirmation_updates=current_event.confirmation_updates+1;
        insert into public.workshop_jobs(id,booking_request_id,customer_id,vehicle_id,reference)
          values('${f.jobId}',new.id,new.customer_id,new.vehicle_id,'PSI-EXAMPLE-JOB') on conflict do nothing;
      end if; return new; end $$;
    create trigger fixture_booking_confirmation after update on public.booking_requests for each row execute function private.fixture_booking_confirmation();
  `);
  const original = await read('20261021053449_diagnostics_repairs_bookings.sql');
  const start = original.indexOf('CREATE OR REPLACE FUNCTION public.confirm_booking_payment');
  const body = original.indexOf('AS $function$', start) + 'AS $function$'.length;
  const end = original.indexOf('$function$', body) + '$function$'.length;
  await db.exec(original.slice(start, end) + ';');
  const foundation = await read('20261014020848_booking_xero_deposit_sync.sql');
  await db.exec(foundation.slice(0, foundation.indexOf('create function private.dispatch_booking_xero_deposits')));
  await db.exec(await read('20261014041304_link_existing_booking_prepayments.sql'));
  await db.exec(`alter table public.booking_xero_deposit_sync add column create_prepayment boolean default true;
    grant usage on schema public,auth to authenticated,service_role; grant select,insert,update on all tables in schema public to service_role;
    alter table public.booking_payment_attempts enable row level security; grant select on public.booking_payment_attempts to authenticated;`);
  await db.exec(await fs.readFile(migrationUrl, 'utf8'));
  await query('insert into auth.users values($1,$2,now()),($3,$4,now())', [f.customerId, f.email, f.staffId, 'staff@example.test']);
  await query("insert into customer_profiles values($1,$2,$3,$4,'0400000000','active')", [f.customerId, f.email, f.firstName, f.lastName]);
  await query("insert into staff_members(user_id,status,role) values($1,'active','owner')", [f.staffId]);
  await query('insert into customer_vehicles(id,customer_id,registration) values($1,$2,$3)', [f.vehicleId, f.customerId, f.registration]);
  await query("insert into booking_requests values($1,$2,$3,'diagnostics','date_approved',10000,'AUD')", [f.bookingId, f.customerId, f.vehicleId]);
  await query("insert into booking_payment_attempts(id,booking_request_id,customer_id,provider,state,amount_cents,bank_reference) values($1,$2,$3,'manual_bank_transfer','bank_transfer_pending',10000,$4)", [f.attemptId, f.bookingId, f.customerId, f.bookingReference]);
  await query(`update booking_xero_deposit_config set enabled=true,tenant_id=$1,bank_account_id=$2,
    bank_transfer_enabled=true,bank_transfer_account_id=$2,bank_transfer_income_code='200',bank_transfer_tax_type='OUTPUT'`, [f.tenantId, f.bankId]);

  const config = { enabled: true, tenantId: f.tenantId, bankAccountId: f.bankId, incomeCode: '200', taxType: 'OUTPUT', contactWritesAllowed: true };
  const state = { contacts: [{ ContactID: f.contactId, Name: `${f.firstName} ${f.lastName}`, EmailAddress: f.email, ContactStatus: 'ACTIVE' }],
    banks: [], credits: [], payments: [], invoices: [], invoiceLink: null, writes: [], failAfterCredit: false, failAfterContact: false, failAfterAllocation: false };
  function addCredit(reference = f.reference, changes = {}) {
    const bank = { BankTransactionID: id(30 + state.banks.length), PrepaymentID: id(50 + state.credits.length), Type: 'RECEIVE-PREPAYMENT',
      Contact: { ContactID: f.contactId }, BankAccount: { AccountID: f.bankId }, CurrencyCode: 'AUD', Status: 'AUTHORISED',
      Total: 100, Reference: reference, DateString: f.receivedDate, ...changes };
    const credit = { PrepaymentID: bank.PrepaymentID, Type: bank.Type, Contact: bank.Contact, CurrencyCode: 'AUD',
      Status: 'AUTHORISED', Total: bank.Total, RemainingCredit: bank.Total, Allocations: [], Payments: [] };
    state.banks.push(bank); state.credits.push(credit); return bank;
  }
  async function api(path, method = 'GET', body, key) {
    const url = new URL(path, 'https://fixture.invalid/'), [collection, identity, sub] = url.pathname.slice(1).split('/');
    if (method !== 'GET') state.writes.push({ path, method, body, key });
    if (method === 'PUT' && collection === 'Contacts') {
      const contact = { ...body.Contacts[0], ContactID: f.contactId, ContactStatus: 'ACTIVE' };
      state.contacts.push(contact);
      if (state.failAfterContact) { state.failAfterContact = false; throw Error('timeout_after_contact'); }
      return { Contacts: [contact] };
    }
    if (method === 'PUT' && collection === 'BankTransactions') {
      const input = body.BankTransactions[0];
      if (input.Type !== 'RECEIVE-PREPAYMENT') throw Error('unexpected_financial_write');
      const bank = addCredit(input.Reference, { Contact: input.Contact, DateString: input.Date });
      if (state.failAfterCredit) { state.failAfterCredit = false; throw Error('timeout_after_credit'); }
      return { BankTransactions: [bank] };
    }
    if (method === 'PUT' && collection === 'Prepayments' && sub === 'Allocations') {
      const credit = state.credits.find(c => c.PrepaymentID === identity);
      credit.Allocations = body.Allocations; credit.RemainingCredit = 0;
      if (state.failAfterAllocation) { state.failAfterAllocation = false; throw Error('timeout_after_allocation'); }
      return {};
    }
    if (method !== 'GET') throw Error('unexpected_financial_write');
    if (collection === 'Accounts') return { Accounts: [{ AccountID: f.bankId, Type: 'BANK', Status: 'ACTIVE', CurrencyCode: 'AUD' }, { Code: '200', Type: 'REVENUE', Status: 'ACTIVE', TaxType: 'OUTPUT' }] };
    if (collection === 'Contacts') return { Contacts: identity ? state.contacts.filter(c => c.ContactID === identity) : state.contacts };
    if (collection === 'BankTransactions' || collection === 'Payments') {
      const rows = collection === 'BankTransactions' ? state.banks : state.payments;
      const field = collection === 'BankTransactions' ? 'BankTransactionID' : 'PaymentID';
      const reference = url.searchParams.get('where')?.match(/^Reference==(".*")$/)?.[1];
      return { [collection]: identity ? rows.filter(row => row[field] === identity) : rows.filter(row => row.Reference === JSON.parse(reference)) };
    }
    if (collection === 'Prepayments') return { Prepayments: identity ? state.credits.filter(c => c.PrepaymentID === identity) : state.credits };
    if (collection === 'Invoices') return { Invoices: state.invoices.filter(i => i.InvoiceID === identity) };
    throw Error('Unexpected fixture API path ' + path);
  }
  const context = async () => (await query('select public.bank_deposit_xero_context($1) value', [f.attemptId]))[0].value;
  const queue = async () => (await query('select * from booking_xero_deposit_sync where payment_attempt_id=$1', [f.attemptId]))[0] ?? null;
  const confirm = async (reference = f.reference, date = f.receivedDate) => (await query('select public.confirm_verified_bank_deposit($1,$2,$3,$4,$5) value', [f.bookingId, reference, f.staffId, date, f.statementLineId ?? null]))[0].value;
  async function run({ retry = false } = {}) {
    if (retry) await query("update booking_xero_deposit_sync set status='pending',available_at=now() where payment_attempt_id=$1", [f.attemptId]);
    const claimed = (await query('select public.claim_booking_xero_deposit($1) value', [f.attemptId]))[0].value;
    if (!claimed) return null;
    const row = claimed;
    const save = async values => {
      const entries = Object.entries(values);
      const assignments = entries.map(([key], n) => `"${key}"=$${n + 3}`).join(',');
      const result = await query(`update booking_xero_deposit_sync set ${assignments} where payment_attempt_id=$1 and lease_token=$2 returning payment_attempt_id`,
        [f.attemptId, row.lease_token, ...entries.map(([key, value]) => key === 'write_intents' ? JSON.stringify(value) : value)]);
      if (result.length !== 1) throw Error('deposit_lease_lost'); Object.assign(row, values);
    };
    const store = {
      context, save,
      claimContact: async receipt => (await query('select public.claim_bank_xero_contact_creation($1) value', [receipt]))[0].value,
      linkContact: async (receipt, contact) => (await query('select public.link_bank_xero_contact($1,$2) value', [receipt, contact]))[0].value,
      invoice: async c => {
        if (!state.invoiceLink) return null;
        const link = { source: 'xero', status: 'imported', source_key: `${f.tenantId}:${state.invoiceLink}`, job_id: f.jobId, record_id: id(90) };
        const record = { id: id(90), job_id: f.jobId, customer_id: f.customerId, vehicle_id: f.vehicleId, kind: 'invoice', published_at: '2026-12-07T00:00:00Z', ...state.recordOverride };
        return selectBookingInvoice([link], record, { tenantId: c.receipt.tenant_id, jobId: f.jobId, customerId: c.receipt.customer_id, vehicleId: c.receipt.vehicle_id });
      },
    };
    try { await processVerifiedBankDeposit(api, store, row, config); }
    catch (error) { await save({ status: 'needs_review', last_error: error.message }); }
    finally { await save({ lease_token: null, lease_until: null }); }
    return queue();
  }
  function addInvoice(changes = {}) {
    state.invoiceLink = id(80);
    const invoice = { InvoiceID: state.invoiceLink, Type: 'ACCREC', Status: 'AUTHORISED', CurrencyCode: 'AUD',
      Contact: { ContactID: f.contactId }, DateString: '2026-12-07', AmountDue: 500, Payments: [], ...changes };
    state.invoices.push(invoice); return invoice;
  }
  return { db, query, fixture, config, state, api, addCredit, addInvoice, context, queue, confirm, run,
    reference: async () => bankDepositReference(await context()), close: () => db.close() };
}
