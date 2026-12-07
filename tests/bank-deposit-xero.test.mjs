import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { bankHarness, id, migrationUrl } from './support/bank-deposit-harness.mjs';
import { bankDepositSyncMessage } from '../mobile/src/lib/bank-deposit-sync.ts';

async function fixture(t, overrides) { const h = await bankHarness(overrides); t.after(() => h.close()); return h; }
test('pending, customer report, booking approval and a calendar fixture never queue a credit', async t => {
  const h = await fixture(t);
  assert.equal(await h.queue(), null); assert.equal(await h.run(), null);
  await h.query('insert into calendar_fixture(booking_id) values($1)', [h.fixture.bookingId]);
  assert.equal(await h.queue(), null); assert.equal(h.state.writes.length, 0);
});
test('a confirmed booking or paid flag without a staff receipt does not enqueue a bank credit', async t => {
  const h = await fixture(t);
  await h.query("update booking_requests set state='confirmed' where id=$1", [h.fixture.bookingId]);
  await h.query("update booking_payment_attempts set state='paid' where id=$1", [h.fixture.attemptId]);
  assert.equal(await h.queue(), null); assert.equal(h.state.writes.length, 0);
});
test('staff confirmation creates exactly one linked AUD 100 prepayment and keeps it unapplied', async t => {
  const h = await fixture(t); await h.confirm(); const result = await h.run();
  assert.equal(result.status, 'waiting_invoice'); assert.equal(h.state.banks.length, 1);
  assert.equal(h.state.credits[0].RemainingCredit, 100); assert.deepEqual(h.state.credits[0].Allocations, []);
  const ctx = await h.context(); assert.equal(ctx.receipt.booking_id, h.fixture.bookingId);
  assert.equal(ctx.receipt.customer_id, h.fixture.customerId); assert.equal(ctx.receipt.vehicle_id, h.fixture.vehicleId);
  assert.equal(ctx.receipt.job_id, h.fixture.jobId); assert.equal(result.prepayment_id, h.state.credits[0].PrepaymentID);
  const entry = h.state.writes.find(w => w.path === 'BankTransactions').body.BankTransactions[0];
  assert.equal(entry.BankAccount.AccountID, h.fixture.bankId); assert.equal(entry.LineItems[0].AccountCode, '200');
  assert.equal(entry.LineItems[0].TaxType, 'OUTPUT'); assert.equal(entry.LineAmountTypes, 'Inclusive');
  assert(entry.Reference.includes(h.fixture.registration)); assert(entry.LineItems[0].Description.includes(h.fixture.bookingId));
});
test('repeat confirmations and processing retries keep one receipt, one credit and one confirmation transition', async t => {
  const h = await fixture(t); await h.confirm(); await h.run();
  await h.confirm('OSKO TEST 100'); await h.run({ retry: true }); await h.run({ retry: true });
  assert.equal(Number((await h.query('select count(*) n from private.booking_bank_receipts'))[0].n), 1);
  assert.equal(h.state.banks.length, 1); assert.equal(h.state.credits.length, 1);
  assert.equal((await h.query('select confirmation_updates from calendar_fixture'))[0].confirmation_updates, 1);
  assert.equal(Number((await h.query('select count(*) n from private.booking_bank_receipt_audit'))[0].n), 1);
});
test('an existing prepayment for the same bank receipt is matched, without another receipt', async t => {
  const h = await fixture(t); const bank = h.addCredit(); await h.confirm(); const result = await h.run();
  assert.equal(result.prepayment_id, bank.PrepaymentID); assert.equal(result.status, 'waiting_invoice');
  assert.equal(h.state.writes.length, 0); assert.equal(h.state.credits.length, 1);
});
test('an existing prepayment with the unique PSI booking reference is reused', async t => {
  const h = await fixture(t); const bank = h.addCredit(h.fixture.bookingReference); await h.confirm();
  assert.equal((await h.run()).prepayment_id, bank.PrepaymentID); assert.equal(h.state.writes.length, 0);
});
test('ambiguous exact email matches are held for staff review with no Xero writes', async t => {
  const h = await fixture(t); h.state.contacts.push({ ...h.state.contacts[0], ContactID: id(70) });
  await h.confirm(); const result = await h.run();
  assert.match(result.last_error, /bank_contact_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('a contact is created only after verified profile lookups find no match, then its mapping is retained', async t => {
  const h = await fixture(t); h.state.contacts = []; await h.confirm(); await h.run(); await h.run({ retry: true });
  assert.equal(h.state.writes.filter(w => w.path === 'Contacts').length, 1); assert.equal(h.state.banks.length, 1);
  assert.deepEqual((await h.context()).contact_ids, [h.fixture.contactId]);
});
test('same-name contact with a different email requires review rather than creating or adopting a contact', async t => {
  const h = await fixture(t); h.state.contacts[0].EmailAddress = 'someone-else@example.test'; await h.confirm();
  assert.match((await h.run()).last_error, /bank_contact_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('unverified PSI email cannot create a contact or a credit', async t => {
  const h = await fixture(t); await h.query('update auth.users set email_confirmed_at=null where id=$1', [h.fixture.customerId]);
  await h.confirm(); assert.match((await h.run()).last_error, /bank_verified_profile_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('a missing actual receipt date is surfaced for review and never invented', async t => {
  const h = await fixture(t); await h.confirm(h.fixture.reference, null);
  assert.match((await h.run()).last_error, /bank_receipt_date_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('supplying missing receipt evidence wakes only that safe held receipt and still creates one credit', async t => {
  const h = await fixture(t); await h.confirm(h.fixture.reference, null); await h.run();
  await h.confirm(h.fixture.reference, h.fixture.receivedDate);
  assert.equal((await h.run()).status, 'waiting_invoice'); assert.equal(h.state.banks.length, 1);
  await assert.rejects(h.confirm(h.fixture.reference, '2026-12-03'), /evidence_mismatch/);
});
test('missing contact-write consent leaves new contacts and credits untouched', async t => {
  const h = await fixture(t); h.state.contacts = []; h.config.contactWritesAllowed = false; await h.confirm();
  assert.match((await h.run()).last_error, /bank_contact_write_consent_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('a timeout after credit creation is recovered by lookup without a second credit', async t => {
  const h = await fixture(t); h.state.failAfterCredit = true; await h.confirm();
  assert.equal((await h.run()).status, 'needs_review'); assert.equal(h.state.banks.length, 1);
  assert.equal((await h.run({ retry: true })).status, 'waiting_invoice'); assert.equal(h.state.banks.length, 1);
});
test('an uncertain write with no visible result is never blindly repeated', async t => {
  const h = await fixture(t); h.state.failAfterCredit = true; await h.confirm(); await h.run();
  h.state.banks = []; h.state.credits = []; const writes = h.state.writes.length;
  assert.match((await h.run({ retry: true })).last_error, /uncertain_previous_bank_write/); assert.equal(h.state.writes.length, writes);
});
test('a timeout after contact creation is recovered without duplicate contacts', async t => {
  const h = await fixture(t); h.state.contacts = []; h.state.failAfterContact = true; await h.confirm(); await h.run();
  assert.equal((await h.run({ retry: true })).status, 'waiting_invoice');
  assert.equal(h.state.writes.filter(w => w.path === 'Contacts').length, 1); assert.equal(h.state.banks.length, 1);
});
test('same amount on an unidentified prepayment is reviewed, not treated as a new deposit', async t => {
  const h = await fixture(t); h.addCredit('UNRELATED-REFERENCE'); await h.confirm();
  assert.match((await h.run()).last_error, /bank_possible_existing_credit/); assert.equal(h.state.writes.length, 0);
});
test('the existing prepayment is allocated only once to the exact verified final invoice', async t => {
  const h = await fixture(t); h.addInvoice(); await h.confirm(); await h.run(); await h.run({ retry: true });
  assert.equal(h.state.credits[0].Allocations[0].Invoice.InvoiceID, h.state.invoiceLink);
  assert.equal(h.state.writes.filter(w => w.path.endsWith('/Allocations')).length, 1);
  assert.equal((await h.queue()).status, 'synced');
});
test('an allocation timeout is recovered from the matching invoice allocation without another write', async t => {
  const h = await fixture(t); h.addInvoice(); h.state.failAfterAllocation = true; await h.confirm(); await h.run();
  assert.equal((await h.run({ retry: true })).status, 'synced');
  assert.equal(h.state.writes.filter(w => w.path.endsWith('/Allocations')).length, 1);
});
test('a different vehicle record or unrelated allocation cannot receive the credit', async t => {
  const h = await fixture(t); h.addInvoice(); h.state.recordOverride = { vehicle_id: id(99) }; await h.confirm();
  assert.match((await h.run()).last_error, /invoice_identity_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('existing payment against the exact final invoice is reused, rather than creating a prepayment', async t => {
  const h = await fixture(t); h.addInvoice(); h.state.payments.push({ PaymentID: id(91), Reference: h.fixture.reference,
    Invoice: { InvoiceID: h.state.invoiceLink }, Account: { AccountID: h.fixture.bankId }, Amount: 100, Status: 'AUTHORISED', DateString: h.fixture.receivedDate });
  await h.confirm(); const result = await h.run(); assert.equal(result.payment_id, id(91));
  assert.equal(result.status, 'synced'); assert.equal(h.state.writes.length, 0);
});
test('a payment on a different receiving date is held without another credit', async t => {
  const h = await fixture(t); h.addInvoice(); h.state.payments.push({ PaymentID: id(91), Reference: h.fixture.reference,
    Invoice: { InvoiceID: h.state.invoiceLink }, Account: { AccountID: h.fixture.bankId }, Amount: 100, Status: 'AUTHORISED', DateString: '2026-12-03' });
  await h.confirm(); assert.match((await h.run()).last_error, /bank_existing_payment/); assert.equal(h.state.writes.length, 0);
});

test('a payment on an unrelated invoice is held, never duplicated or moved', async t => {
  const h = await fixture(t); h.addInvoice(); h.state.payments.push({ PaymentID: id(91), Reference: h.fixture.reference,
    Invoice: { InvoiceID: id(92) }, Account: { AccountID: h.fixture.bankId }, Amount: 100, Status: 'AUTHORISED' });
  await h.confirm(); assert.match((await h.run()).last_error, /bank_existing_payment/); assert.equal(h.state.writes.length, 0);
});
test('a second booking cannot reuse the same bank receipt, including punctuation variants', async t => {
  const h = await fixture(t); await h.confirm(); await h.run();
  await h.query("insert into booking_requests values($1,$2,$3,'service','date_approved',10000,'AUD')", [id(101), h.fixture.customerId, h.fixture.vehicleId]);
  await h.query("insert into booking_payment_attempts(id,booking_request_id,customer_id,provider,state,amount_cents) values($1,$2,$3,'manual_bank_transfer','bank_transfer_pending',10000)", [id(102), id(101), h.fixture.customerId]);
  await assert.rejects(h.query('select public.confirm_verified_bank_deposit($1,$2,$3,$4)', [id(101), 'OSKO TEST 100', h.fixture.staffId, h.fixture.receivedDate]), /bank_receipt_already_used/);
  assert.equal((await h.query('select state from booking_requests where id=$1', [id(101)]))[0].state, 'date_approved');
  assert.equal(h.state.banks.length, 1);
});
test('a bank statement line cannot be reused under a different reference or another booking', async t => {
  const h = await fixture(t, { statementLineId: id(110) }); await h.confirm(); await h.run();
  await h.query("insert into booking_requests values($1,$2,$3,'service','date_approved',10000,'AUD')", [id(101), h.fixture.customerId, h.fixture.vehicleId]);
  await h.query("insert into booking_payment_attempts(id,booking_request_id,customer_id,provider,state,amount_cents) values($1,$2,$3,'manual_bank_transfer','bank_transfer_pending',10000)", [id(102), id(101), h.fixture.customerId]);
  await assert.rejects(h.query('select public.confirm_verified_bank_deposit($1,$2,$3,$4,$5)', [id(101), 'DIFFERENT-REFERENCE', h.fixture.staffId, h.fixture.receivedDate, id(110)]), /unique_statement_line/);
  assert.equal(h.state.banks.length, 1);
  assert.equal((await h.query('select state from booking_requests where id=$1', [id(101)]))[0].state, 'date_approved');
});
test('wrong receiving account and disabled bank sync are held without touching Stripe configuration', async t => {
  const h = await fixture(t); await h.confirm(); h.config.enabled = false;
  assert.match((await h.run()).last_error, /bank_account_configuration_requires_review/);
  h.config.enabled = true; h.config.bankAccountId = id(111);
  assert.match((await h.run({ retry: true })).last_error, /bank_receipt_identity_requires_review/);
  assert.equal(h.state.writes.length, 0);
});
test('migration retry does not enqueue historical bank deposits or change existing Stripe queue rows', async t => {
  const h = await fixture(t); await h.query("update booking_payment_attempts set state='paid' where id=$1", [h.fixture.attemptId]);
  await h.query("insert into booking_payment_attempts(id,booking_request_id,customer_id,provider,state,amount_cents) values($1,$2,$3,'stripe','paid',10000)", [id(120), h.fixture.bookingId, h.fixture.customerId]);
  await h.query("update booking_xero_deposit_sync set status='synced',payment_id=$2 where payment_attempt_id=$1", [id(120), id(122)]);
  const stripeBefore = (await h.query('select to_jsonb(s) value from booking_xero_deposit_sync s where payment_attempt_id=$1', [id(120)]))[0].value;
  await h.db.exec(await fs.readFile(migrationUrl, 'utf8')); assert.equal(await h.queue(), null);
  assert.deepEqual((await h.query('select to_jsonb(s) value from booking_xero_deposit_sync s where payment_attempt_id=$1', [id(120)]))[0].value, stripeBefore);
  await assert.rejects(h.confirm(), /historical_bank_deposit_requires_review/);
});
test('mismatched receiving account, contact, currency or amount cannot adopt an existing credit', async t => {
  const h = await fixture(t); const bank = h.addCredit(); const original = structuredClone(bank); await h.confirm();
  for (const change of [{ BankAccount: { AccountID: id(130) } }, { Contact: { ContactID: id(131) } }, { CurrencyCode: 'USD' }, { Total: 99 }]) {
    Object.assign(bank, original, change);
    assert.equal((await h.run({ retry: true })).status, 'needs_review');
    assert.equal(h.state.writes.length, 0);
  }
});
test('a prepayment already allocated elsewhere is not moved or duplicated', async t => {
  const h = await fixture(t); h.addCredit(); h.state.credits[0].RemainingCredit = 0;
  h.state.credits[0].Allocations = [{ Invoice: { InvoiceID: id(132) }, Amount: 100 }]; await h.confirm();
  assert.match((await h.run()).last_error, /bank_credit_allocation_requires_review/); assert.equal(h.state.writes.length, 0);
});
test('a wrong deposit amount cannot pass the unchanged payment confirmation rules', async t => {
  const h = await fixture(t); await h.query('update booking_payment_attempts set amount_cents=30000 where id=$1', [h.fixture.attemptId]);
  await assert.rejects(h.confirm(), /does not match approved booking/); assert.equal(await h.queue(), null);
});
test('customers cannot call the staff confirmation RPC, reset receipt identities or read another staff status', async t => {
  const h = await fixture(t);
  assert.equal((await h.query("select has_function_privilege('authenticated','public.confirm_verified_bank_deposit(uuid,text,uuid,date,uuid)','execute') allowed"))[0].allowed, false);
  assert.equal((await h.query("select has_table_privilege('authenticated','private.booking_bank_receipts','update') allowed"))[0].allowed, false);
  await h.db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${h.fixture.customerId}',false); select set_config('request.jwt.claims','{"aal":"aal2"}',false);`);
  await assert.rejects(h.query('select staff_bank_deposit_sync_status($1)', [h.fixture.bookingId]), /aal2_staff_access_required/);
});
test('a job created after confirmation is bound once before the Xero credit is written', async t => {
  const h = await fixture(t); await h.confirm();
  await h.query('delete from workshop_jobs where id=$1', [h.fixture.jobId]);
  assert.equal((await h.context()).receipt.job_id, null);
  await h.query('insert into workshop_jobs(id,booking_request_id,customer_id,vehicle_id,reference) values($1,$2,$3,$4,$5)',
    [h.fixture.jobId, h.fixture.bookingId, h.fixture.customerId, h.fixture.vehicleId, 'PSI-EXAMPLE-JOB']);
  assert.equal((await h.run()).status, 'waiting_invoice');
  const receipt = (await h.context()).receipt;
  assert.equal(receipt.job_id, h.fixture.jobId);
  assert.match(h.state.writes.find(w => w.path === 'BankTransactions').body.BankTransactions[0].LineItems[0].Description, new RegExp(h.fixture.jobId));
  assert.equal((await h.query("select count(*)::int total from private.booking_bank_receipt_audit where details ? 'job_id'"))[0].total, 1);
});

test('private receipt, audit and contact intent tables retain RLS and deny direct customer access', async t => {
  const h = await fixture(t);
  for (const name of ['booking_bank_receipts', 'booking_bank_receipt_audit', 'bank_xero_contact_intents']) {
    const result = (await h.query(`select c.relrowsecurity rls,
      has_table_privilege('authenticated','private.${name}','select,insert,update,delete') client_access
      from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private' and c.relname=$1`, [name]))[0];
    assert.equal(result.rls, true); assert.equal(result.client_access, false);
  }
  assert.equal((await h.query("select has_function_privilege('anon','public.bank_deposit_xero_context(uuid)','execute') allowed"))[0].allowed, false);
});
test('an inactive staff verifier is rejected before any payment transition', async t => {
  const h = await fixture(t); await h.query("update staff_members set status='inactive'");
  await assert.rejects(h.confirm(), /bank_verification_requires_review/); assert.equal(await h.queue(), null);
});
test('customer removal retains the receipt deduplication guard without blocking profile deletion', async t => {
  const h = await fixture(t, { statementLineId: id(110) }); await h.confirm(); await h.run();
  await h.query('delete from booking_xero_deposit_sync where payment_attempt_id=$1', [h.fixture.attemptId]);
  await h.query('delete from booking_payment_attempts where id=$1', [h.fixture.attemptId]);
  await h.query('delete from customer_profiles where user_id=$1', [h.fixture.customerId]);
  const receipt = (await h.query('select * from private.booking_bank_receipts'))[0];
  assert.equal(receipt.customer_id, null); assert.equal(receipt.payment_attempt_id, null);
  assert.equal(receipt.source_statement_line_id, id(110)); assert.equal(receipt.reference_key, 'OSKOTEST100');
});
test('two worker claims cannot acquire the same queue lease', async t => {
  const h = await fixture(t); await h.confirm();
  const results = await Promise.all([h.query('select claim_booking_xero_deposit($1) value', [h.fixture.attemptId]), h.query('select claim_booking_xero_deposit($1) value', [h.fixture.attemptId])]);
  assert.equal(results.filter(rows => rows[0].value !== null).length, 1);
});
test('staff messages distinguish pending, queued, credited, failed and review without implying another deposit', () => {
  const value = { amount_cents: 10000, error: null, prepayment_id: null, payment_id: null, allocated: false, updated_at: null };
  assert.match(bankDepositSyncMessage({ ...value, status: 'pending_verification' }), /No Xero credit/);
  assert.match(bankDepositSyncMessage({ ...value, status: 'pending' }), /queued/);
  assert.match(bankDepositSyncMessage({ ...value, status: 'waiting_invoice', prepayment_id: id(50) }), /unapplied/);
  assert.match(bankDepositSyncMessage({ ...value, status: 'failed' }), /Do not record another deposit/);
  assert.match(bankDepositSyncMessage({ ...value, status: 'needs_review', error: 'bank_receipt_date_requires_review' }), /actual bank receipt date/);
});
