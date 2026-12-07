import { uuid } from './xero-runtime.ts';
import { allowFinancialWrite, bookingPrepaymentApplied, cents, verifyBookingPrepayment, verifyDepositInvoice } from './xero-deposit-policy.ts';
import { xeroInvoiceDate } from './xero-invoice-date.ts';

type Row = Record<string, any>;
export type BankXeroApi = (path: string, method?: string, body?: Row, key?: string) => Promise<Row>;
export type BankDepositStore = {
  context(): Promise<Row>;
  save(values: Row): Promise<void>;
  claimContact(receiptId: string): Promise<boolean>;
  linkContact(receiptId: string, contactId: string): Promise<boolean>;
  invoice(context: Row): Promise<string | null>;
};
export type BankDepositConfig = {
  enabled: boolean; tenantId: string; bankAccountId: string | null;
  incomeCode: string | null; taxType: string | null; contactWritesAllowed: boolean;
};
function review(code: string): never { throw new Error(`${code}_requires_review`); }
const normalize = (value: unknown) => String(value ?? '').trim().toLowerCase();
const complete = (response: Row, key: string): Row[] => {
  if (!Array.isArray(response[key]) || response[key].length >= 100) review('bank_lookup_incomplete');
  return response[key];
};

export function bankDepositReference(context: Row) {
  return `PSI bank ${context.vehicle.registration} ${context.attempt.bank_reference ?? context.booking.id} ${context.receipt.id}`;
}

export function validateVerifiedBankContext(context: Row, row: Row, config: BankDepositConfig) {
  const { receipt: r, attempt: a, booking: b, vehicle: v, customer: c } = context ?? {};
  if (!r || !a || !b || !v || !c || !uuid(r.id) || !uuid(r.verified_by)
    || row.bank_receipt_id !== r.id || row.payment_attempt_id !== a.id
    || a.state !== 'paid' || a.provider !== 'manual_bank_transfer'
    || a.currency !== 'AUD' || r.currency !== 'AUD' || ![10000, 30000].includes(a.amount_cents)
    || r.amount_cents !== a.amount_cents || a.provider_payment_id !== r.transaction_reference
    || !r.verified_at || !['confirmed', 'completed'].includes(b.state)
    || a.booking_request_id !== b.id || r.booking_id !== b.id
    || a.customer_id !== b.customer_id || r.customer_id !== b.customer_id || c.id !== b.customer_id
    || v.id !== b.vehicle_id || r.vehicle_id !== b.vehicle_id || v.customer_id !== b.customer_id
    || r.tenant_id !== config.tenantId || r.receiving_account_id !== config.bankAccountId
    || !/^[A-Z0-9 -]{1,15}$/.test(v.registration ?? '')
    || !/^[A-Z0-9 ./-]{6,80}$/.test(r.transaction_reference ?? '')) review('bank_receipt_identity');
  if (!config.enabled || !uuid(config.bankAccountId) || !config.incomeCode || config.taxType !== 'OUTPUT') {
    review('bank_account_configuration');
  }
}

async function findContact(api: BankXeroApi, context: Row): Promise<string | null> {
  const ids = context.contact_ids;
  if (!Array.isArray(ids) || ids.length > 1) review('bank_contact');
  if (ids.length === 1) {
    if (!uuid(ids[0])) review('bank_contact');
    const rows = complete(await api(`Contacts/${ids[0]}`), 'Contacts');
    if (rows.length !== 1 || rows[0].ContactID !== ids[0] || rows[0].ContactStatus !== 'ACTIVE') review('bank_contact');
    return ids[0];
  }
  const email = context.customer.verified_email;
  const name = `${context.customer.first_name ?? ''} ${context.customer.last_name ?? ''}`.trim();
  if (typeof email !== 'string' || !email.includes('@') || !name) review('bank_verified_profile');
  const number = `PSI-${context.customer.id}`;
  const all = new Map<string, Row>();
  for (const term of [email, name, number]) {
    for (const contact of complete(await api(`Contacts?searchTerm=${encodeURIComponent(term)}&includeArchived=true&page=1`), 'Contacts')) {
      if (!uuid(contact.ContactID)) review('bank_contact');
      all.set(contact.ContactID, contact);
    }
  }
  const matches = [...all.values()].filter(c => normalize(c.EmailAddress) === normalize(email) || c.AccountNumber === number);
  if (matches.length > 1) review('bank_contact');
  if (matches.length === 1) {
    const match = matches[0];
    if (match.ContactStatus !== 'ACTIVE' || normalize(match.EmailAddress) !== normalize(email)) review('bank_contact');
    if ([...all.values()].some(c => c.ContactID !== match.ContactID && normalize(c.Name) === normalize(name))) review('bank_contact');
    return match.ContactID;
  }
  // A matching name without matching verified email is ambiguous, not permission
  // to create a second contact or to attach the deposit to that person.
  if ([...all.values()].some(c => normalize(c.Name) === normalize(name))) review('bank_contact');
  return null;
}

export async function processVerifiedBankDeposit(
  api: BankXeroApi, store: BankDepositStore, row: Row, config: BankDepositConfig,
) {
  const context = await store.context();
  validateVerifiedBankContext(context, row, config);
  const { receipt, attempt, booking, vehicle, customer } = context;
  const accountResponse = await api('Accounts');
  if (!Array.isArray(accountResponse.Accounts)) review('bank_account_configuration');
  const accounts: Row[] = accountResponse.Accounts;
  const receiving = accounts.find(a => a.AccountID === config.bankAccountId);
  const income = accounts.find(a => a.Code === config.incomeCode);
  if (receiving?.Type !== 'BANK' || receiving.Status !== 'ACTIVE' || receiving.CurrencyCode !== 'AUD'
    || income?.Type !== 'REVENUE' || income.Status !== 'ACTIVE' || income.TaxType !== config.taxType) review('bank_account_configuration');
  const reference = bankDepositReference(context);
  const references = [...new Set([reference, receipt.transaction_reference, `PSI app deposit ${receipt.transaction_reference}`,
    ...(attempt.bank_reference ? [attempt.bank_reference] : [])])];
  let contactId = await findContact(api, context);
  const banks = new Map<string, Row>(), payments = new Map<string, Row>();
  for (const ref of references) {
    for (const bank of complete(await api(`BankTransactions?where=${encodeURIComponent(`Reference==${JSON.stringify(ref)}`)}&page=1`), 'BankTransactions')) {
      if (!uuid(bank.BankTransactionID)) review('bank_existing_receipt');
      banks.set(bank.BankTransactionID, bank);
    }
    for (const payment of complete(await api(`Payments?where=${encodeURIComponent(`Reference==${JSON.stringify(ref)}`)}&page=1`), 'Payments')) {
      if (!uuid(payment.PaymentID)) review('bank_existing_payment');
      payments.set(payment.PaymentID, payment);
    }
  }
  if (banks.size > 1 || payments.size > 1 || (banks.size && payments.size)) review('bank_duplicate_receipt');
  if (row.payment_id) {
    const stored = complete(await api(`Payments/${row.payment_id}`), 'Payments');
    if (stored.length !== 1 || stored[0].PaymentID !== row.payment_id
      || (payments.size && !payments.has(row.payment_id)) || banks.size) review('bank_existing_payment');
    payments.set(row.payment_id, stored[0]);
  }
  const invoiceId = await store.invoice(context);
  if (payments.size) {
    const payment = [...payments.values()][0];
    if (!contactId || !invoiceId || payment.Invoice?.InvoiceID !== invoiceId || payment.Status !== 'AUTHORISED'
      || payment.Account?.AccountID !== config.bankAccountId || cents(payment.Amount) !== receipt.amount_cents
      || !references.includes(payment.Reference)
      || (receipt.received_date && xeroInvoiceDate(payment) !== receipt.received_date)) review('bank_existing_payment');
    const invoice = complete(await api(`Invoices/${invoiceId}`), 'Invoices');
    if (invoice.length !== 1 || invoice[0].InvoiceID !== invoiceId || invoice[0].Contact?.ContactID !== contactId
      || invoice[0].Type !== 'ACCREC' || invoice[0].CurrencyCode !== 'AUD'
      || !['AUTHORISED', 'PAID'].includes(invoice[0].Status)) review('bank_existing_payment');
    if (!await store.linkContact(receipt.id, contactId)) review('bank_contact');
    await store.save({ payment_id: payment.PaymentID, invoice_id: invoiceId, status: 'synced', last_error: null });
    return;
  }
  let bank: Row | null = null;
  if (row.prepayment_id && !row.prepayment_bank_transaction_id) review('bank_existing_receipt');
  if (row.prepayment_bank_transaction_id) {
    const detail = complete(await api(`BankTransactions/${row.prepayment_bank_transaction_id}`), 'BankTransactions');
    if (detail.length !== 1 || detail[0].BankTransactionID !== row.prepayment_bank_transaction_id) review('bank_existing_receipt');
    bank = detail[0];
    if (banks.size && !banks.has(bank.BankTransactionID)) review('bank_duplicate_receipt');
  } else if (banks.size) {
    const id = [...banks.keys()][0];
    const detail = complete(await api(`BankTransactions/${id}`), 'BankTransactions');
    if (detail.length !== 1 || detail[0].BankTransactionID !== id) review('bank_existing_receipt');
    bank = detail[0];
  }
  if (!bank) {
    // No accounting API claims are made about imported bank statement lines.
    // An actual receipt date is required before creating a dated accounting entry.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receipt.received_date ?? '')) review('bank_receipt_date');
    if (contactId) {
      const credits = complete(await api(`Prepayments?where=${encodeURIComponent(`Contact.ContactID==Guid("${contactId}")`)}&page=1`), 'Prepayments');
      if (credits.some(c => c.Type === 'RECEIVE-PREPAYMENT' && ['AUTHORISED', 'PAID'].includes(c.Status)
        && c.CurrencyCode === 'AUD' && cents(c.Total) === receipt.amount_cents)) review('bank_possible_existing_credit');
    }
    if (row.write_intents?.bank_prepayment) review('uncertain_previous_bank_write');
    if (!contactId) {
      if (!config.contactWritesAllowed) review('bank_contact_write_consent');
      if (!await store.claimContact(receipt.id)) review('uncertain_previous_contact_write');
      const name = `${customer.first_name ?? ''} ${customer.last_name ?? ''}`.trim();
      const result = complete(await api('Contacts', 'PUT', { Contacts: [{
        Name: name, FirstName: customer.first_name, LastName: customer.last_name,
        EmailAddress: customer.verified_email, AccountNumber: `PSI-${customer.id}`,
      }] }, `psi-bank-contact-${customer.id}`), 'Contacts');
      if (result.length !== 1 || result[0].HasValidationErrors || !uuid(result[0].ContactID)
        || normalize(result[0].EmailAddress) !== normalize(customer.verified_email)
        || result[0].ContactStatus !== 'ACTIVE') review('bank_contact_creation');
      contactId = result[0].ContactID;
    }
    if (!await store.linkContact(receipt.id, contactId)) review('bank_contact');
    allowFinancialWrite(row.write_intents?.bank_prepayment);
    await store.save({ write_intents: { ...row.write_intents, bank_prepayment: { started_at: new Date().toISOString() } } });
    const result = complete(await api('BankTransactions', 'PUT', { BankTransactions: [{
      Type: 'RECEIVE-PREPAYMENT', BankAccount: { AccountID: config.bankAccountId }, Contact: { ContactID: contactId },
      Date: receipt.received_date, Reference: reference, LineAmountTypes: 'Inclusive',
      LineItems: [{ Description: `Verified bank receipt ${receipt.transaction_reference}. ${vehicle.registration}. Booking ${booking.id}. Job ${receipt.job_id ?? 'pending'}. Statement line ${receipt.source_statement_line_id ?? 'not supplied'}.`,
        Quantity: 1, UnitAmount: receipt.amount_cents / 100, AccountCode: config.incomeCode, TaxType: config.taxType }],
    }] }, `psi-bank-prepayment-${receipt.id}`), 'BankTransactions');
    if (result.length !== 1 || !uuid(result[0].BankTransactionID) || result[0].HasValidationErrors) review('bank_credit_write');
    const detail = complete(await api(`BankTransactions/${result[0].BankTransactionID}`), 'BankTransactions');
    if (detail.length !== 1 || detail[0].BankTransactionID !== result[0].BankTransactionID) review('bank_credit_write');
    bank = detail[0];
  }
  if (!contactId || bank.Contact?.ContactID !== contactId || !uuid(bank.BankTransactionID) || !uuid(bank.PrepaymentID)
    || bank.Type !== 'RECEIVE-PREPAYMENT' || bank.BankAccount?.AccountID !== config.bankAccountId
    || bank.CurrencyCode !== 'AUD' || !['AUTHORISED', 'PAID'].includes(bank.Status)
    || bank.HasValidationErrors || cents(bank.Total) !== receipt.amount_cents || !references.includes(bank.Reference)
    || (receipt.received_date && xeroInvoiceDate(bank) !== receipt.received_date)
    || (row.prepayment_id && row.prepayment_id !== bank.PrepaymentID)) review('bank_existing_receipt');
  if (!await store.linkContact(receipt.id, contactId)) review('bank_contact');
  const details = complete(await api(`Prepayments/${bank.PrepaymentID}`), 'Prepayments');
  if (details.length !== 1) review('bank_credit_identity');
  const prepayment = details[0];
  verifyBookingPrepayment(prepayment, bank.PrepaymentID, contactId, receipt.amount_cents);
  await store.save({ prepayment_bank_transaction_id: bank.BankTransactionID, prepayment_contact_id: contactId,
    prepayment_id: bank.PrepaymentID, fee_cents: 0, net_cents: receipt.amount_cents,
    bank_reconciled: bank.IsReconciled === true ? true : bank.IsReconciled === false ? false : null });
  if (!invoiceId) {
    if ((prepayment.Allocations?.length ?? 0) > 0 || cents(prepayment.RemainingCredit) !== receipt.amount_cents) review('bank_credit_allocation');
    await store.save({ status: 'waiting_invoice', last_error: null, available_at: new Date(Date.now() + 300000).toISOString() });
    return;
  }
  const invoices = complete(await api(`Invoices/${invoiceId}`), 'Invoices');
  if (invoices.length !== 1 || invoices[0].InvoiceID !== invoiceId) review('bank_invoice_identity');
  const invoice = invoices[0];
  if (invoice.Contact?.ContactID !== contactId || invoice.Type !== 'ACCREC' || invoice.CurrencyCode !== 'AUD'
    || !['AUTHORISED', 'PAID'].includes(invoice.Status)) review('bank_invoice_identity');
  if (!bookingPrepaymentApplied(prepayment, invoiceId, receipt.amount_cents)) {
    if (invoice.Payments?.some((p: Row) => cents(p.Amount) === receipt.amount_cents)) review('bank_possible_existing_payment');
    verifyDepositInvoice(invoice, contactId, receipt.amount_cents);
    allowFinancialWrite(row.write_intents?.bank_allocation);
    await store.save({ write_intents: { ...row.write_intents, bank_allocation: { started_at: new Date().toISOString() } } });
    const paidDate = xeroInvoiceDate(bank), invoiceDate = xeroInvoiceDate(invoice);
    await api(`Prepayments/${bank.PrepaymentID}/Allocations`, 'PUT', {
      Allocations: [{ Invoice: { InvoiceID: invoiceId }, Amount: receipt.amount_cents / 100, Date: invoiceDate > paidDate ? invoiceDate : paidDate }],
    }, `psi-bank-allocation-${receipt.id}`);
    const proof = complete(await api(`Prepayments/${bank.PrepaymentID}`), 'Prepayments');
    if (proof.length !== 1 || !bookingPrepaymentApplied(proof[0], invoiceId, receipt.amount_cents)) review('bank_allocation_write');
  }
  await store.save({ invoice_id: invoiceId, prepayment_applied: true, status: 'synced', last_error: null });
}
