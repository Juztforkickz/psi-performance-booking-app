import { xeroDescriptionRegistration } from './xero-invoice-registration.ts';
import type { XeroInvoice } from './xero-invoice-match.ts';
import { rewardsPaymentFacts } from './rewards-payments.ts';
import { rewardCents, xeroTimestamp, type RewardsInvoice } from './rewards-policy.ts';

type Admin = { rpc: (name: string, input: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };
type Queue = { id: string; job_id: string | null; record_id: string | null; xero_sync_lease: string;
  xero_sync_revision: number; xero_sync_previous_status: string | null; identifiers: Record<string, unknown> };
const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);

const partsOnlyWording = (invoice: XeroInvoice) => /\b(?:PARTS|SUPPLY)\s+ONLY\b/iu.test(
  [invoice.Reference ?? '', ...(invoice.LineItems ?? []).map(item => item.Description ?? '')].join('\n'));

/** Read actual invoiced scope, never turn product fitment notes into labour. */
export function automaticInvoiceScope(invoice: XeroInvoice): 'workshop' | 'parts_only' | null {
  const lines = (invoice.LineItems ?? []).flatMap(item => (item.Description ?? '').split(/\r?\n/u))
    .map(line => line.trim().replace(/^[-*]\s*/u, '')).filter(Boolean);
  const work = lines.some(line => !/\b(?:NOT|WITHOUT|NO|TO BE|QUOTE|QUOTATION|EXCLUDES?|EXCLUDED)\b/iu.test(line)
    && !/\b(?:LABOU?R|INSTALLATION|FITTING)\b.*\b(?:NOT INCLUDED|EXTRA|SEPARATE|BY CUSTOMER)\b/iu.test(line)
    && !/^(?:INSTALLATION|FITTING)\s+(?:KIT|HARDWARE|INSTRUCTIONS|GUIDE|BRACKET)\b/iu.test(line)
    && !/^FITTED\s+(?:SUIT|SUITS|FOR)\b/iu.test(line)
    && /(?:\bLABOU?R\b|^INSTALLATION(?:\s*(?:$|:)|\s+(?:OF|TO)\b)|\b(?:SUPPLY|SUPPLIED)\s+(?:AND|&)\s+FIT(?:TED)?\b|\bCARRIED\s+OUT\b|^(?:REPLACED|FITTED|INSTALLED)\s+\S)/iu.test(line));
  if (work) return partsOnlyWording(invoice) ? null : 'workshop';
  if (partsOnlyWording(invoice)) return 'parts_only';
  // Unclear descriptions remain reviewable. Product names cannot prove a visit.
  const products = lines.filter(line => !/^(?:REGISTRATION|REGO|REG|VIN|KMS?|ODOMETER|VEHICLE|YEAR|MAKE|MODEL)\s*[:#=]/iu.test(line));
  const product = /^(?:PARTS?|MERCHANDISE|T-?SHIRT|SHIRT|HOODIE|CAP|KEY\s*RING|KEY\s*TAG|INTERCHILLER\b|INSTALLATION KIT\b)/iu;
  const catalog = /^(?:KAP INDUSTRIES FIRE EXTINGUISHER BRACKET|FIRE EXTINGUISHER\s+1\s?KG)$/iu;
  return products.some(line => product.test(line) || catalog.test(line)) && products.every(line =>
    product.test(line) || catalog.test(line)
    || /^(?:FITS?|SUITS?|SUITABLE FOR)\b/iu.test(line)) ? 'parts_only' : null;
}

/** Settlement requires fresh original receipt evidence, not a zero balance,
 * write-off or credit note. Reuse the existing payment verifier, not its ledger. */
export async function automaticInvoicePaid(invoice: RewardsInvoice,
  read: (kind: string, id: string) => Promise<Record<string, unknown>>): Promise<boolean> {
  if (invoice.Status !== 'PAID') return false;
  const paidDate = xeroTimestamp(invoice.FullyPaidOnDate);
  if (!paidDate || paidDate.slice(0, 10) > new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())) return false;
  const total = rewardCents(invoice.Total), paid = rewardCents(invoice.AmountPaid), due = rewardCents(invoice.AmountDue);
  const credited = rewardCents(invoice.AmountCredited ?? 0);
  const sum = (rows: { AppliedAmount?: number }[] | undefined) => (rows ?? []).reduce((result, row) => {
    const amount = rewardCents(row.AppliedAmount); if (amount < 0) throw new Error('xero_payment_allocation_review');
    return result + amount;
  }, 0);
  if (total <= 0 || due !== 0 || paid < 0 || total !== paid + credited || sum(invoice.CreditNotes) !== 0
    || credited !== sum(invoice.Prepayments) + sum(invoice.Overpayments)) return false;
  const facts = await rewardsPaymentFacts(invoice, read);
  return facts.length > 0 && facts.every(f => f.accounting_date <= paidDate.slice(0, 10))
    && facts.reduce((result, f) => result + f.amount_cents, 0) === total;
}

/** Fresh read-only contact lookup. Neither an invoice filename nor a name can
 * authorise an account link. The database also verifies the account's email. */
export async function xeroContactEmail(token: string, tenantId: string, contactId: string, request: typeof fetch = fetch) {
  if (!token || /[\r\n]/u.test(token) || !uuid(tenantId) || !uuid(contactId)) throw new Error('xero_contact_configuration_required');
  const response = await request(`https://api.xero.com/api.xro/2.0/Contacts/${contactId}`, {
    headers: { Authorization: `Bearer ${token}`, 'xero-tenant-id': tenantId, Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw new Error('xero_reauthorisation_required');
    if (response.status === 403) throw new Error('xero_contact_permission_required');
    if (response.status === 429) throw new Error('xero_rate_limited_retry_later');
    if (response.status === 404) return null;
    throw new Error('xero_contact_fetch_retry');
  }
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel(); throw new Error('xero_contact_response_invalid');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('xero_contact_response_invalid');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 262144) { await reader.cancel(); throw new Error('xero_contact_response_invalid'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let body;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('xero_contact_response_invalid'); }
  const rows = body?.Contacts;
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.ContactID !== contactId) throw new Error('xero_contact_identity_changed');
  const email = rows[0].EmailAddress;
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim()) ? email.trim().toLowerCase() : null;
}

export async function automaticXeroTarget(admin: Admin, queue: Queue, invoice: XeroInvoice, tenantId: string,
  invoiceDate: string, knownContact: boolean, readContact: () => Promise<string | null>,
  verifyPayment: () => Promise<boolean>, onReview: (reason: string) => void = () => {}) {
  const review = (reason: string) => { onReview(reason); return null; };
  if (queue.job_id || queue.record_id || queue.identifiers.partsOnly === true
    || ['waiting_for_customer', 'ignored', 'imported'].includes(queue.xero_sync_previous_status ?? '')
    || invoice.Type !== 'ACCREC' || invoice.Status !== 'PAID'
    || invoice.CurrencyCode !== 'AUD' || invoice.SentToContact !== true
    || !uuid(tenantId) || !uuid(invoice.InvoiceID) || !uuid(invoice.Contact?.ContactID)
    || !uuid(queue.id) || !uuid(queue.xero_sync_lease)) return null;
  const labelledRegistration = xeroDescriptionRegistration(invoice);
  const hasLabel = (invoice.LineItems ?? []).some(item => (item.Description ?? '').split(/\r?\n/u)
    .some(line => /^\s*(?:REGISTRATION|REGO|REG)\s*[:#=]/iu.test(line)));
  if ((hasLabel && !labelledRegistration) || (!knownContact && !labelledRegistration)) return review('invoice_vehicle_evidence_required');
  const scope = automaticInvoiceScope(invoice);
  if (!scope) return review('invoice_scope_requires_review');
  try { if (!await verifyPayment()) return review('invoice_payment_evidence_required'); }
  catch (error) {
    const code = error instanceof Error ? error.message : '';
    // Missing original evidence is a review hold, not an endless download retry.
    // Transient Xero transport, rate limits and login errors keep their retry path.
    if (/^rewards_[a-z0-9_]+$/u.test(code) && code !== 'rewards_payment_fetch_retry') return review(code.replace(/^rewards_/u,'invoice_'));
    throw error;
  }
  const email = knownContact ? null : await readContact();
  if (!knownContact && !email) return review('verified_customer_link_required');
  const { data, error } = await admin.rpc('auto_match_xero_invoice', {
    p_queue_id: queue.id, p_lease: queue.xero_sync_lease, p_revision: queue.xero_sync_revision,
    p_invoice_id: invoice.InvoiceID, p_contact_id: invoice.Contact.ContactID, p_contact_email: email,
    p_registration: labelledRegistration, p_invoice_reference: invoice.Reference ?? '',
    p_invoice_number: invoice.InvoiceNumber ?? '', p_invoice_date: invoiceDate,
    p_scope: scope,
  });
  if (error) throw new Error('xero_automatic_match_retry');
  const result = data as { status?: string; reason?: string; job_id?: unknown; customer_id?: unknown; vehicle_id?: unknown; parts_only?: boolean } | null;
  if (result?.status !== 'matched') return review(result?.reason ?? 'automatic_customer_vehicle_match_required');
  return result?.status === 'matched' && uuid(result.customer_id) && uuid(result.vehicle_id)
    && (result.parts_only === true ? result.job_id === null : uuid(result.job_id)) ? result : null;
}
