import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.112.3';
import { openXeroTokens, sealXeroTokens } from '../_shared/xero-token-crypto.ts';
import { xeroInvoiceReader } from '../_shared/xero-invoice-fetch.ts';
import { xeroInvoiceOdometerKm, xeroWorkshopOdometer } from '../_shared/xero-invoice-odometer.ts';
import { xeroInvoiceDate } from '../_shared/xero-invoice-date.ts';
import { invoiceIdentity, selectExistingInvoiceByIdentity } from '../_shared/xero-invoice-dedupe.ts';
import { matchXeroInvoice, type VerifiedContactLink, type XeroInvoice } from '../_shared/xero-invoice-match.ts';
import { xeroDescriptionRegistration, xeroInvoiceMatchesVehicle } from '../_shared/xero-invoice-registration.ts';
import { parseXeroTokenSet, requestXeroTokenRefresh } from '../_shared/xero-token-refresh.ts';
import { waitingInvoiceRefreshReason, reviewNotificationRequired } from '../_shared/xero-sync-decision.ts';
import { automaticInvoicePaid, automaticXeroTarget, xeroContactEmail } from '../_shared/xero-automatic-match.ts';
import { rewardsPaymentReader } from '../_shared/rewards-payments.ts';
import { paymentPdfFingerprint, needsCanonicalPdfRefresh, revisionPaths } from '../_shared/xero-paid-pdf-revision.ts';


declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

type QueueRow = {
  id: string;
  source_key: string;
  status: string;
  identifiers: Record<string, unknown>;
  job_id: string | null;
  attempt_count: number;
  reason: string | null;
  record_id: string | null;
  xero_sync_revision: number;
  xero_sync_lease: string;
  xero_sync_previous_status: string | null;
};

type ImportTarget = {
  customerId: string;
  vehicleId: string;
  jobId: string | null;
  bookingRequestId: string | null;
  sourceReference: string;
  partsOnly: boolean;
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const env = (name: string) => Deno.env.get(name)?.trim() ?? '';
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
const errorCode = (value: unknown) => ((value instanceof Error ? value.message : String(value ?? 'xero_import_failed')).toLowerCase().replace(/[^a-z0-9_-]+/gu, '_').replace(/^_+|_+$/gu, '') || 'xero_import_failed').slice(0, 160);

async function verifyXeroAccess(accessToken: string, tenantId: string) {
  const url = new URL('https://api.xero.com/api.xro/2.0/Invoices');
  url.searchParams.set('IDs', '00000000-0000-4000-8000-000000000000');
  url.searchParams.set('summaryOnly', 'true');
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${accessToken}`, 'xero-tenant-id': tenantId, Accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw new Error('xero_reauthorisation_required');
    if (response.status === 403) throw new Error('xero_invoice_permission_required');
    if (response.status === 429) throw new Error('xero_rate_limited_retry_later');
    throw new Error('xero_temporarily_unavailable');
  }
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    await response.body?.cancel();
    throw new Error('xero_unexpected_response');
  }
  if (Number(response.headers.get('content-length')) > 262144) {
    await response.body?.cancel();
    throw new Error('xero_response_too_large');
  }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.Invoices)) throw new Error('xero_invalid_invoice_response');
}

function invoiceDate(invoice: XeroInvoice) {
  return xeroInvoiceDate(invoice);
}

function optionalInvoiceDate(invoice: XeroInvoice) {
  try { return invoiceDate(invoice); } catch { return null; }
}

function invoiceAmountCents(invoice: XeroInvoice) {
  if (!Number.isFinite(invoice.Total) || Number(invoice.Total) < 0) throw new Error('xero_invoice_total_requires_review');
  const cents = Math.round(Number(invoice.Total) * 100);
  if (!Number.isSafeInteger(cents) || cents > 2147483647) throw new Error('xero_invoice_total_requires_review');
  return cents;
}

function optionalAmountCents(value: unknown) {
  if (!Number.isFinite(Number(value)) || Number(value) < 0) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents <= 2147483647 ? cents : null;
}

function suggestedWorkSummary(invoice: XeroInvoice) {
  const descriptions = Array.isArray(invoice.LineItems)
    ? invoice.LineItems
      .map(item => typeof item?.Description === 'string' ? item.Description.replace(/\s+/gu, ' ').trim() : '')
      .filter(Boolean)
    : [];
  const unique = [...new Set(descriptions)].join('; ').slice(0, 2000);
  const number = typeof invoice.InvoiceNumber === 'string' && invoice.InvoiceNumber.trim()
    ? invoice.InvoiceNumber.trim().slice(0, 120)
    : 'Xero invoice';
  return unique || `Work invoiced under ${number}. Verify the completed work before closing the booking.`;
}

async function syncServiceCompletionCandidate(
  admin: SupabaseClient,
  matched: { bookingRequestId: string | null; customerId: string; vehicleId: string; jobId: string },
  invoice: XeroInvoice,
  recordId: string,
) {
  if (!matched.bookingRequestId) return;
  const { data: booking, error: bookingError } = await admin
    .from('booking_requests')
    .select('id,booking_type,state,customer_id,vehicle_id')
    .eq('id', matched.bookingRequestId)
    .maybeSingle();
  if (bookingError) throw new Error('xero_booking_lookup_failed');
  if (!booking || booking.booking_type !== 'service' || booking.state !== 'confirmed'
    || booking.customer_id !== matched.customerId || booking.vehicle_id !== matched.vehicleId) return;

  const invoiceNumber = typeof invoice.InvoiceNumber === 'string' && invoice.InvoiceNumber.trim()
    ? invoice.InvoiceNumber.trim().slice(0, 120)
    : String(invoice.InvoiceID).slice(0, 8).toUpperCase();
  const invoiceStatus = invoice.Status === 'PAID' ? 'PAID' : 'AUTHORISED';
  const { error } = await admin.from('service_completion_candidates').upsert({
    booking_request_id: booking.id,
    job_id: matched.jobId,
    customer_id: matched.customerId,
    vehicle_id: matched.vehicleId,
    source_record_id: recordId,
    invoice_number: invoiceNumber,
    invoice_status: invoiceStatus,
    suggested_completed_date: invoiceDate(invoice),
    suggested_summary: suggestedWorkSummary(invoice),
  }, { onConflict: 'booking_request_id' });
  if (error) throw new Error('xero_completion_candidate_failed');
}

const hexDigest = async (bytes: Uint8Array<ArrayBuffer>) => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0'),
).join('');

async function ensureImmutablePdf(admin: SupabaseClient, path: string, bytes: Uint8Array<ArrayBuffer>, sha: string) {
  const bucket = admin.storage.from('performance-vault');
  const uploaded = await bucket.upload(path, bytes, { contentType:'application/pdf', cacheControl:'0', upsert:false });
  // A crash/retry may have already produced this immutable version. Never overwrite it.
  const downloaded = await bucket.download(path);
  if (downloaded.error || !downloaded.data) throw new Error(uploaded.error ? 'xero_revision_storage_upload_failed' : 'xero_revision_storage_readback_failed');
  const saved = new Uint8Array(await downloaded.data.arrayBuffer());
  if (saved.byteLength !== bytes.byteLength || await hexDigest(saved) !== sha) throw new Error('xero_revision_storage_digest_failed');
}
async function deterministicRevisionId(input: string) {
  const hex = await hexDigest(new TextEncoder().encode(input));
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export async function refreshPublishedXeroPdf(admin: SupabaseClient, reader: ReturnType<typeof xeroInvoiceReader>, invoice: XeroInvoice, matched: ImportTarget, queued: QueueRow, recordId: string, enriched: Record<string,unknown>) {
  const fingerprint = paymentPdfFingerprint(invoice);
  if (fingerprint === null) return;
  const { data: root, error } = await admin.from('vault_records').select('id,customer_id,vehicle_id,job_id,source,source_reference,kind,invoice_canonical_id,published_at,amount_cents,currency')
    .eq('id',recordId).maybeSingle();
  if (error || !root || root.customer_id !== matched.customerId || root.vehicle_id !== matched.vehicleId || root.job_id !== matched.jobId || root.kind !== 'invoice' || root.invoice_canonical_id !== null || !root.published_at) throw new Error('xero_saved_record_target_mismatch');
  // Protect workshop/staff-uploaded canonical records: only exact Xero source UUID is eligible.
  if (!needsCanonicalPdfRefresh(root.source,root.source_reference,matched.sourceReference,fingerprint,queued.identifiers.pdfPaymentFingerprint)) return;
  if (root.currency !== 'AUD' || Number(root.amount_cents) !== Number(fingerprint.split(':')[1])) throw new Error('xero_invoice_revision_total_mismatch');
  if (!uuid(invoice.Contact?.ContactID) || !uuid(invoice.InvoiceID) || !uuid(queued.identifiers.invoiceId) || invoice.InvoiceID !== queued.identifiers.invoiceId) throw new Error('xero_saved_record_target_mismatch');
  const { data: assets, error: assetsError } = await admin.from('vault_assets').select('id,customer_id,vehicle_id,record_id,object_path,size_bytes,sha256,ready,mime_type')
    .eq('record_id',recordId);
  if (assetsError || !assets || assets.length !== 1) throw new Error('xero_published_invoice_asset_requires_review');
  const asset=assets[0];
  if (!asset.ready || asset.mime_type !== 'application/pdf' || asset.customer_id !== root.customer_id || asset.vehicle_id !== root.vehicle_id || asset.record_id !== root.id || !uuid(asset.id)
      || !asset.object_path.startsWith(`${root.customer_id}/${root.vehicle_id}/${root.id}/${asset.id}/`) || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('xero_published_invoice_asset_requires_review');
  const pdf = await reader.pdf(invoice.InvoiceID);
  // A payment mutation while the PDF is rendering must not update the fingerprint.
  const after = await reader.invoice(invoice.InvoiceID);
  if (after.InvoiceID !== invoice.InvoiceID || after.Contact?.ContactID !== invoice.Contact?.ContactID || paymentPdfFingerprint(after) !== fingerprint)
    throw new Error('xero_invoice_revision_changed_retry');
  const newSha=await hexDigest(pdf);
  if (newSha === asset.sha256) {
    // A known payment transition without changed PDF bytes is not a completed refresh.
    if (typeof queued.identifiers.pdfPaymentFingerprint === 'string' || Number(fingerprint.split(':')[2]) > 0 || invoice.Status === 'PAID') throw new Error('xero_revision_source_pdf_unchanged_retry');
    enriched.pdfPaymentFingerprint=fingerprint;
    return;
  }
  const old = await admin.storage.from('performance-vault').download(asset.object_path);
  if (old.error || !old.data) throw new Error('xero_revision_previous_pdf_missing');
  const oldBytes = new Uint8Array(await old.data.arrayBuffer());
  if (oldBytes.byteLength !== Number(asset.size_bytes) || await hexDigest(oldBytes) !== asset.sha256) throw new Error('xero_revision_previous_digest_failed');
  const historyId=await deterministicRevisionId('history:'+recordId+':'+asset.sha256);
  const historyAsset=await deterministicRevisionId('asset:'+recordId+':'+asset.sha256);
  const freshAsset=await deterministicRevisionId('current:'+recordId+':'+newSha);
  const paths=revisionPaths(root.customer_id,root.vehicle_id,root.id,asset.id,freshAsset,historyId,historyAsset,newSha);
  await ensureImmutablePdf(admin, paths.archived, oldBytes, asset.sha256);
  await ensureImmutablePdf(admin, paths.fresh, pdf, newSha);
  const {error: promotionError}=await admin.rpc('promote_verified_xero_pdf_revision',{p_root:root.id,p_contact:invoice.Contact?.ContactID,p_customer:root.customer_id,p_vehicle:root.vehicle_id,p_job:root.job_id,p_source_reference:matched.sourceReference,p_asset:asset.id,p_new_asset:freshAsset,p_old_sha:asset.sha256,p_old_size:asset.size_bytes,p_old_path:asset.object_path,p_new_sha:newSha,p_new_size:pdf.byteLength,p_new_path:paths.fresh,p_history:historyId,p_history_asset:historyAsset,p_history_path:paths.archived,p_queue:queued.id,p_lease:queued.xero_sync_lease,p_revision:queued.xero_sync_revision,p_fingerprint:fingerprint});
  if (promotionError) throw new Error('xero_revision_atomic_promotion_failed');
  enriched.pdfPaymentFingerprint=fingerprint;
}

async function refreshedAccess(admin: SupabaseClient, tenantId: string) {
  const encryptionKey = env('XERO_TOKEN_ENCRYPTION_KEY');
  const clientId = env('XERO_CLIENT_ID');
  const clientSecret = env('XERO_CLIENT_SECRET');
  if (!encryptionKey || !clientId || !clientSecret) throw new Error('xero_refresh_configuration_required');

  const { data: claim, error: claimError } = await admin.rpc('claim_xero_refresh', { p_tenant_id: tenantId });
  if (claimError || !claim || !uuid(claim.lock_token) || !Number.isFinite(Number(claim.revision)) || typeof claim.sealed_tokens !== 'string') {
    throw new Error(errorCode(claimError ?? 'xero_refresh_claim_failed'));
  }
  let committed = false;
  try {
    const current = parseXeroTokenSet(await openXeroTokens(claim.sealed_tokens, tenantId, encryptionKey));
    const refreshed = await requestXeroTokenRefresh(current.refresh_token, clientId, clientSecret);
    const sealed = await sealXeroTokens({ ...refreshed, scope: refreshed.scope ?? current.scope, refreshed_at: new Date().toISOString() }, tenantId, encryptionKey);
    const { error: commitError } = await admin.rpc('commit_xero_refresh', {
      p_tenant_id: tenantId,
      p_lock_token: claim.lock_token,
      p_expected_revision: Number(claim.revision),
      p_sealed_tokens: sealed,
    });
    if (commitError) throw new Error('xero_refresh_conflict');
    committed = true;
    return { accessToken: refreshed.access_token, ownerId: String(claim.owner_id) };
  } finally {
    if (!committed) await admin.rpc('release_xero_refresh', { p_tenant_id: tenantId, p_lock_token: claim.lock_token });
  }
}

async function setQueue(admin: SupabaseClient, queued: QueueRow, values: Record<string, unknown>) {
  const { data, error } = await admin.rpc('finish_xero_invoice_sync', {
    p_id: queued.id, p_lease: queued.xero_sync_lease,
    p_revision: queued.xero_sync_revision, p_values: values,
  });
  if (error || data !== true) throw new Error('xero_queue_update_failed');
}

async function findPublishedWorkshopInvoice(
  admin: SupabaseClient,
  reference: string,
  invoiceNumber: string,
  occurredOn: string,
  confirmedJobId?: string | null,
  customerId?: string,
  vehicleId?: string,
  partsOnly = false,
) {
  const normalizedReference = ` ${reference.toUpperCase().replace(/[^A-Z0-9]+/gu, ' ').trim()} `;
  const titles = [`Invoice ${invoiceNumber}`, `Xero invoice ${invoiceNumber}`];
  let query = admin
    .from('vault_records')
    .select('id,job_id,customer_id,vehicle_id,title,occurred_on,published_at,created_at,invoice_canonical_id')
    .eq('kind', 'invoice')
    .not('published_at', 'is', null);
  if (uuid(customerId) && uuid(vehicleId)) {
    query = query.eq('customer_id', customerId).eq('vehicle_id', vehicleId).is('invoice_canonical_id', null);
    // A parts sale may already have a protected PC invoice on a real visit.
    // Reuse that publication without moving it or asserting another visit.
    if (partsOnly) query = query.in('source', ['staff', 'xero']).eq('currency', 'AUD');
    else query = query.filter('job_id', uuid(confirmedJobId) ? 'not.is' : 'is', 'null');
    query = query.order('created_at', { ascending: true }).limit(partsOnly ? 501 : 500);
  } else if (uuid(confirmedJobId)) {
    query = query.eq('job_id', confirmedJobId).order('created_at', { ascending: true }).limit(200);
  } else {
    query = query.in('title', titles).limit(3);
  }
  const { data: records, error: recordError } = await query;
  if (recordError) throw new Error('workshop_invoice_duplicate_lookup_failed');
  if (!records?.length) return null;
  if (partsOnly) {
    if (records.length > 500) throw new Error('xero_published_invoice_lookup_limit_requires_review');
    const expected = invoiceIdentity(invoiceNumber);
    if (!expected) return null;
    const matches = records.filter(record => invoiceIdentity(record.title) === expected);
    if (matches.length > 1) throw new Error('xero_published_invoice_ambiguous_requires_review');
    const record = matches[0];
    if (!record) return null;
    const { data: asset, error: assetError } = await admin.from('vault_assets').select('id')
      .eq('record_id', record.id).eq('customer_id', customerId).eq('vehicle_id', vehicleId)
      .eq('mime_type', 'application/pdf').eq('ready', true).limit(1).maybeSingle();
    if (assetError) throw new Error('workshop_invoice_asset_lookup_failed');
    if (!asset) throw new Error('xero_published_invoice_pdf_requires_review');
    return record;
  }
  if ((uuid(customerId) && uuid(vehicleId)) || uuid(confirmedJobId)) {
    return selectExistingInvoiceByIdentity(records, invoiceNumber, record => record.title);
  }

  const vehicleIds = [...new Set(records.map(record => record.vehicle_id).filter(uuid))];
  const { data: vehicles, error: vehicleError } = await admin
    .from('customer_vehicles')
    .select('id,customer_id,registration,archived_at')
    .in('id', vehicleIds);
  if (vehicleError) throw new Error('workshop_invoice_vehicle_lookup_failed');
  const vehicleById = new Map((vehicles ?? []).map(vehicle => [vehicle.id, vehicle]));
  const matches = records.filter(record => {
    const vehicle = vehicleById.get(record.vehicle_id);
    const registration = String(vehicle?.registration ?? '').toUpperCase().replace(/[^A-Z0-9]+/gu, '');
    return Boolean(
      vehicle
      && !vehicle.archived_at
      && vehicle.customer_id === record.customer_id
      && registration
      && normalizedReference.includes(` ${registration} `)
      && (!record.occurred_on || record.occurred_on === occurredOn)
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

async function findExistingVehicleInvoice(
  admin: SupabaseClient,
  customerId: string,
  vehicleId: string,
  invoiceNumber: string,
) {
  const { data: invoices, error } = await admin
    .from('invoices')
    .select('id,customer_id,vehicle_id,invoice_number,created_at')
    .eq('customer_id', customerId)
    .eq('vehicle_id', vehicleId)
    .is('archived_at', null)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) throw new Error('vehicle_invoice_duplicate_lookup_failed');
  return selectExistingInvoiceByIdentity(invoices ?? [], invoiceNumber, invoice => invoice.invoice_number);
}

async function alertOwnerForReview(admin: SupabaseClient, ownerId: string, queued: QueueRow, identifiers: Record<string, unknown>) {
  if (!reviewNotificationRequired(queued.xero_sync_previous_status, queued.reason, String(identifiers.reviewReason ?? ''))) return;
  const invoiceNumber = typeof identifiers.invoiceNumber === 'string' && identifiers.invoiceNumber.trim()
    ? identifiers.invoiceNumber.trim()
    : 'Xero sales invoice';
  const contactName = typeof identifiers.contactName === 'string' && identifiers.contactName.trim()
    ? identifiers.contactName.trim()
    : 'an unmatched contact';
  const sourceEventKey = `xero_invoice_review:${queued.id}`;
  const { data: inserted, error: eventError } = await admin.from('notification_events').upsert({
    recipient_user_id: ownerId,
    booking_request_id: null,
    kind: 'xero_invoice_review',
    title: 'Xero sales invoice needs review',
    body: `${invoiceNumber} for ${contactName} could not be matched automatically. Open Imports & drafts to review it.`.slice(0, 240),
    deep_link: '/staff',
    source_event_key: sourceEventKey,
  }, { onConflict: 'source_event_key', ignoreDuplicates: true }).select('id').maybeSingle();
  if (eventError) throw new Error('xero_review_alert_failed');
  let eventId = inserted?.id;
  if (!eventId) {
    const { data: existing, error } = await admin.from('notification_events').select('id').eq('source_event_key', sourceEventKey).single();
    if (error || !existing) throw new Error('xero_review_alert_missing');
    eventId = existing.id;
  }
  const { error: pushError } = await admin.from('push_notification_jobs').upsert({
    event_id: eventId,
    booking_request_id: null,
    recipient_user_id: ownerId,
  }, { onConflict: 'event_id', ignoreDuplicates: true });
  if (pushError) throw new Error('xero_review_push_queue_failed');

  const supabaseUrl = env('SUPABASE_URL');
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const response = await fetch(`${supabaseUrl}/functions/v1/process-push-notifications`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'process_queue' }),
  });
  await response.body?.cancel();
}

function invoiceIdentifiers(queued: QueueRow, invoice: XeroInvoice) {
  const contactId = invoice.Contact?.ContactID;
  const reference = typeof invoice.Reference === 'string' ? invoice.Reference.trim().toUpperCase() : '';
  return {
    ...queued.identifiers,
    contactId: uuid(contactId) ? contactId : null,
    contactName: typeof invoice.Contact?.Name === 'string' ? invoice.Contact.Name.slice(0, 160) : null,
    reference,
    descriptionRegistration: xeroDescriptionRegistration(invoice),
    invoiceNumber: typeof invoice.InvoiceNumber === 'string' ? invoice.InvoiceNumber.slice(0, 120) : null,
    invoiceDate: optionalInvoiceDate(invoice),
    totalCents: (() => { try { return invoiceAmountCents(invoice); } catch { return null; } })(),
    amountDueCents: optionalAmountCents(invoice.AmountDue),
    amountPaidCents: optionalAmountCents(invoice.AmountPaid),
    currency: invoice.CurrencyCode ?? null,
    invoiceStatus: invoice.Status ?? null,
    sentToContact: invoice.SentToContact === true,
  };
}

async function inspectInvoice(admin: SupabaseClient, queueId: string) {
  const { data: queued, error } = await admin.from('vault_import_queue')
    .select('id,source_key,status,identifiers,job_id,attempt_count')
    .eq('id', queueId).eq('source', 'xero').in('status', ['needs_review', 'failed']).maybeSingle();
  if (error) throw new Error('xero_queue_unavailable');
  if (!queued) throw new Error('xero_import_not_reviewable');
  const { tenantId, invoiceId } = queued.identifiers;
  if (!uuid(tenantId) || !uuid(invoiceId)) throw new Error('xero_queue_identity_invalid');
  const { accessToken } = await refreshedAccess(admin, tenantId);
  const invoice = await xeroInvoiceReader(accessToken, tenantId).invoice(invoiceId);
  if (invoice.Type !== 'ACCREC' || !['AUTHORISED', 'PAID'].includes(invoice.Status ?? '')
    || invoice.CurrencyCode !== 'AUD' || invoice.SentToContact !== true || !uuid(invoice.Contact?.ContactID)) {
    throw new Error('xero_invoice_details_required');
  }
  const identifiers = invoiceIdentifiers(queued as QueueRow, invoice);
  const { data: updated, error: updateError } = await admin.from('vault_import_queue')
    .update({ identifiers }).eq('id', queueId).eq('status', queued.status).select('id').maybeSingle();
  if (updateError) throw new Error('xero_inspection_save_failed');
  if (!updated) throw new Error('xero_import_not_reviewable');
  return { identifiers };
}

async function invoiceWorkshopReading(admin: SupabaseClient, matched: ImportTarget, invoice: XeroInvoice) {
  let odometer = { odometer_km: null as number | null, odometer_recorded_on: null as string | null };
  if (!matched.partsOnly && matched.jobId && xeroInvoiceOdometerKm(invoice) !== null) {
    const { data: readingJob, error: readingError } = await admin.from('workshop_jobs')
    .select('id,customer_id,vehicle_id,job_date').eq('id', matched.jobId)
    .eq('customer_id', matched.customerId).eq('vehicle_id', matched.vehicleId).maybeSingle();
    if (readingError) throw new Error('xero_odometer_job_lookup_failed');
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const datePart = (name: string) => parts.find(part => part.type === name)?.value ?? '';
    const today = `${datePart('year')}-${datePart('month')}-${datePart('day')}`;
    odometer = xeroWorkshopOdometer(invoice, matched, readingJob, today);
  }
  return odometer;
}

async function fillMissingInvoiceOdometer(admin: SupabaseClient, matched: ImportTarget, invoice: XeroInvoice, recordId: string, legacy = false) {
  const odometer = await invoiceWorkshopReading(admin, matched, invoice);
  if (odometer.odometer_km === null) return;
  let query = admin.from(legacy ? 'invoices' : 'vault_records').update(odometer)
    .eq('id', recordId).eq('customer_id', matched.customerId).eq('vehicle_id', matched.vehicleId)
    .is('odometer_km', null).is('odometer_recorded_on', null);
  query = legacy ? query.eq('record_source', 'psi_record').is('archived_at', null)
    : query.eq('kind', 'invoice').eq('job_id', matched.jobId).neq('source', 'customer_entry').not('published_at', 'is', null);
  const { error } = await query;
  if (error) throw new Error('xero_odometer_save_failed');
}

async function importInvoice(admin: SupabaseClient, queued: QueueRow) {
  const tenantId = queued.identifiers.tenantId;
  const invoiceId = queued.identifiers.invoiceId;
  if (!uuid(tenantId) || !uuid(invoiceId)) throw new Error('xero_queue_identity_invalid');

  const { accessToken, ownerId } = await refreshedAccess(admin, tenantId);
  const reader = xeroInvoiceReader(accessToken, tenantId);
  const invoice = await reader.invoice(invoiceId);
  const contactId = invoice.Contact?.ContactID;
  const reference = typeof invoice.Reference === 'string' ? invoice.Reference.trim().toUpperCase() : '';

  // Supplier bills belong in Xero, not in the customer-facing PSI workflow.
  // Remove the short-lived webhook queue row as soon as Xero identifies it.
  if (invoice.Type !== 'ACCREC' && !queued.record_id && queued.xero_sync_previous_status !== 'waiting_for_customer') {
    const { error } = await admin.from('vault_import_queue').delete().eq('id', queued.id);
    if (error) throw new Error('xero_supplier_bill_cleanup_failed');
    return { id: queued.id, status: 'excluded', reason: 'supplier_bill' };
  }

  const enriched: Record<string, unknown> = invoiceIdentifiers(queued, invoice);
  if (queued.xero_sync_previous_status === 'waiting_for_customer') {
    let changed = invoice.Type !== 'ACCREC' ? 'not_customer_sales_invoice' : waitingInvoiceRefreshReason(queued.identifiers, enriched);
    if (uuid(queued.identifiers.verifiedWorkshopVehicleId) && uuid(queued.identifiers.verifiedWorkshopContactId)) {
      const { data: vehicle, error } = await admin.from('workshop_vehicles').select('id,workshop_contact_id,registration,status')
        .eq('id', queued.identifiers.verifiedWorkshopVehicleId).maybeSingle();
      if (error) throw new Error('waiting_vehicle_lookup_failed');
      if (!vehicle || vehicle.status !== 'active' || vehicle.workshop_contact_id !== queued.identifiers.verifiedWorkshopContactId
        || !xeroInvoiceMatchesVehicle(invoice, '', vehicle.registration)) changed = 'vehicle_ownership_requires_review';
    }
    // Legacy waiting entries with no saved target stay waiting. A refresh cannot
    // infer a target or turn an owner's hold into an import or invitation.
    await setQueue(admin, queued, {
      status: changed ? 'needs_review' : 'waiting_for_customer',
      identifiers: { ...enriched, xeroContactName: enriched.contactName, contactName: queued.identifiers.contactName },
      reason: changed ?? queued.reason, last_error_code: null,
    });
    // Waiting refreshes never invite a customer or publish a new invoice.
    return { id: queued.id, status: changed ? 'needs_review' : 'waiting_for_customer', reason: changed ?? queued.reason };
  }
  if (invoice.Type !== 'ACCREC') {
    await setQueue(admin, queued, { status: 'needs_review', identifiers: enriched, reason: 'not_customer_sales_invoice', last_error_code: null });
    return { id: queued.id, status: 'needs_review', reason: 'not_customer_sales_invoice' };
  }
  if (!['AUTHORISED', 'PAID'].includes(invoice.Status ?? '')) {
    await setQueue(admin, queued, {
      status: 'needs_review', identifiers: enriched, reason: 'invoice_status_requires_review',
      completed_at: null, last_error_code: null,
    });
    await alertOwnerForReview(admin, ownerId, queued, { ...enriched, reviewReason: 'invoice_status_requires_review' }).catch(() => undefined);
    return { id: queued.id, status: 'needs_review', reason: 'invoice_status_requires_review' };
  }
  const occurredOn = typeof enriched.invoiceDate === 'string' ? enriched.invoiceDate : null;
  if (!occurredOn) {
    await setQueue(admin, queued, {
      status: 'needs_review', identifiers: enriched, reason: 'invoice_date_requires_review',
      completed_at: null, last_error_code: null,
    });
    await alertOwnerForReview(admin, ownerId, queued, { ...enriched, reviewReason: 'invoice_date_requires_review' }).catch(() => undefined);
    return { id: queued.id, status: 'needs_review', reason: 'invoice_date_requires_review' };
  }

  const invoiceNumber = typeof invoice.InvoiceNumber === 'string' && invoice.InvoiceNumber.trim()
    ? invoice.InvoiceNumber.trim().slice(0, 120)
    : invoiceId.slice(0, 8).toUpperCase();
  // Every duplicate path must pass fresh verified customer and vehicle checks.

  const { data: linked, error: linkError } = uuid(contactId)
    ? await admin.rpc('xero_customer_link_context', { p_tenant_id: tenantId, p_contact_id: contactId })
    : { data: null, error: null };
  if (linkError) throw new Error('xero_customer_link_unavailable');
  let links = linked && typeof linked === 'object' && uuid(linked.customer_id) ? [linked as VerifiedContactLink] : [];
  let automaticReason = 'automatic_invoice_verification_required';
  const automatic = !queued.job_id && !queued.record_id && queued.identifiers.partsOnly !== true
    ? await automaticXeroTarget(admin, queued, invoice, tenantId, occurredOn, links.length === 1,
      async () => {
        const email = await xeroContactEmail(accessToken, tenantId, contactId ?? '');
        if (email) enriched.automaticContactEmail = email;
        return email;
      }, () => automaticInvoicePaid(invoice, rewardsPaymentReader(accessToken, tenantId)),
      reason => { if (/^[a-z0-9_]{1,100}$/u.test(reason)) automaticReason = reason; }) : null;
  if (automatic) {
    const refreshed = await admin.rpc('xero_customer_link_context', { p_tenant_id: tenantId, p_contact_id: contactId });
    if (refreshed.error || !uuid(refreshed.data?.customer_id)) throw new Error('xero_customer_link_unavailable');
    links = [refreshed.data as VerifiedContactLink];
    if (automatic.parts_only) Object.assign(enriched, { partsOnly: true,
      partsOnlyCustomerId: automatic.customer_id, partsOnlyVehicleId: automatic.vehicle_id });
  } else if (!queued.job_id && !queued.record_id && queued.identifiers.partsOnly !== true) {
    const reason = automaticReason;
    await setQueue(admin, queued, { status: 'needs_review', identifiers: enriched, reason,
      completed_at: null, last_error_code: null });
    await alertOwnerForReview(admin, ownerId, queued, { ...enriched, reviewReason: reason }).catch(() => undefined);
    return { id: queued.id, status: 'needs_review', reason };
  }
  let matched: ImportTarget;
  if (enriched.partsOnly === true) {
    const customerId = enriched.partsOnlyCustomerId;
    const vehicleId = enriched.partsOnlyVehicleId;
    const verifiedLink = links.length === 1 ? links[0] : null;
    if (!uuid(customerId) || !uuid(vehicleId)
      || invoice.Status !== 'AUTHORISED' && invoice.Status !== 'PAID'
      || invoice.CurrencyCode !== 'AUD'
      || invoice.SentToContact !== true
      || !uuid(contactId)
      || !verifiedLink
      || verifiedLink.customer_id !== customerId
      || !uuid(verifiedLink.verified_by)
      || !Number.isFinite(Date.parse(verifiedLink.verified_at))) {
      throw new Error('xero_parts_only_verification_failed');
    }
    const [{ data: customer, error: customerError }, { data: vehicle, error: vehicleError }] = await Promise.all([
      admin.from('customer_profiles').select('user_id').eq('user_id', customerId).eq('account_state', 'active').maybeSingle(),
      admin.from('customer_vehicles').select('id,customer_id,archived_at').eq('id', vehicleId).eq('customer_id', customerId).is('archived_at', null).maybeSingle(),
    ]);
    if (customerError || vehicleError) throw new Error('xero_parts_only_target_lookup_failed');
    if (!customer || !vehicle) throw new Error('xero_parts_only_customer_vehicle_mismatch');
    matched = {
      customerId,
      vehicleId,
      jobId: null,
      bookingRequestId: null,
      sourceReference: `${tenantId}:${invoiceId}`,
      partsOnly: true,
    };
  } else {
    const confirmedJobId = queued.job_id ?? (uuid(automatic?.job_id) ? automatic.job_id : null);
    let jobsQuery = admin.from('workshop_jobs').select('id,reference,customer_id,vehicle_id,booking_request_id');
    jobsQuery = confirmedJobId
      ? jobsQuery.eq('id', confirmedJobId)
      : jobsQuery.eq('reference', reference);
    const { data: jobs, error: jobsError } = await jobsQuery.limit(2);
    if (jobsError) throw new Error('xero_job_lookup_failed');
    const vehicleIds = [...new Set((jobs ?? []).map(job => job.vehicle_id).filter(uuid))];
    const { data: vehicles, error: vehiclesError } = vehicleIds.length
      ? await admin.from('customer_vehicles').select('id,customer_id,registration,archived_at').in('id', vehicleIds)
      : { data: [], error: null };
    if (vehiclesError) throw new Error('xero_vehicle_lookup_failed');
    const customerIds = [...new Set(links.map(link => link.customer_id))];
    const { data: activeCustomers, error: customerError } = customerIds.length
      ? await admin.from('customer_profiles').select('user_id').in('user_id', customerIds).eq('account_state', 'active')
      : { data: [], error: null };
    if (customerError) throw new Error('xero_customer_lookup_failed');

    const jobMatch = matchXeroInvoice({
      tenantId,
      expectedTenantId: tenantId,
      expectedInvoiceId: invoiceId,
      invoice,
      links,
      jobs: jobs ?? [],
      vehicles: vehicles ?? [],
      activeCustomerIds: (activeCustomers ?? []).map(customer => customer.user_id),
      confirmedJobId,
    });
    if (jobMatch.status === 'needs_review') {
      await setQueue(admin, queued, {
        status: 'needs_review', identifiers: enriched, reason: jobMatch.reason,
        completed_at: null, last_error_code: null,
      });
      // The invoice must remain reviewable even if alert delivery is temporarily unavailable.
      await alertOwnerForReview(admin, ownerId, queued, { ...enriched, reviewReason: jobMatch.reason }).catch(() => undefined);
      return { id: queued.id, status: 'needs_review', reason: jobMatch.reason };
    }
    matched = { ...jobMatch, partsOnly: false };
  }

  const [publishedMatchedInvoice, existingVehicleInvoice] = await Promise.all([
    matched.jobId || matched.partsOnly ? findPublishedWorkshopInvoice(
      admin,
      reference,
      invoiceNumber,
      occurredOn,
      matched.jobId,
      matched.customerId,
      matched.vehicleId,
      matched.partsOnly,
    ) : null,
    findExistingVehicleInvoice(admin, matched.customerId, matched.vehicleId, invoiceNumber),
  ]);
  if (publishedMatchedInvoice) {
    if (publishedMatchedInvoice.customer_id !== matched.customerId || publishedMatchedInvoice.vehicle_id !== matched.vehicleId
      || (queued.record_id && queued.record_id !== publishedMatchedInvoice.id)) throw new Error('xero_saved_record_target_mismatch');
    const retainedMatch = { ...matched, jobId: publishedMatchedInvoice.job_id };
    await refreshPublishedXeroPdf(admin, reader, invoice, retainedMatch, queued, publishedMatchedInvoice.id, enriched);
    await fillMissingInvoiceOdometer(admin, retainedMatch, invoice, publishedMatchedInvoice.id);
    if (!retainedMatch.partsOnly && retainedMatch.jobId) await syncServiceCompletionCandidate(admin, { ...retainedMatch, jobId: retainedMatch.jobId }, invoice, publishedMatchedInvoice.id);
    await setQueue(admin, queued, {
      status: 'imported',
      job_id: publishedMatchedInvoice.job_id,
      record_id: publishedMatchedInvoice.id,
      identifiers: enriched,
      reason: matched.partsOnly
        ? 'Invoice already published for this verified customer vehicle. Its existing file and workshop history were retained without creating another visit or invoice.'
        : 'Already published for this verified PSI workshop job; the Xero copy was not duplicated.',
      completed_at: new Date().toISOString(),
      last_error_code: null,
    });
    return { id: queued.id, status: 'imported', recordId: publishedMatchedInvoice.id, duplicate: true };
  }
  if (existingVehicleInvoice) {
    if (queued.record_id) throw new Error('xero_saved_record_target_mismatch');
    await fillMissingInvoiceOdometer(admin, matched, invoice, existingVehicleInvoice.id, true);
    await setQueue(admin, queued, {
      status: 'imported',
      job_id: matched.jobId,
      record_id: null,
      identifiers: enriched,
      reason: 'This invoice number is already in the matched vehicle folder. The Xero copy was not added.',
      completed_at: new Date().toISOString(),
      last_error_code: null,
    });
    return { id: queued.id, status: 'imported', duplicate: true };
  }

  const sourceReference = matched.sourceReference;
  const { data: existing, error: existingError } = await admin.from('vault_records').select('id,published_at,customer_id,vehicle_id,job_id').eq('source', 'xero').eq('source_reference', sourceReference).maybeSingle();
  if (existingError) throw new Error('xero_record_lookup_failed');
  if (existing && (existing.customer_id !== matched.customerId || existing.vehicle_id !== matched.vehicleId || existing.job_id !== matched.jobId
    || (queued.record_id && queued.record_id !== existing.id))) throw new Error('xero_saved_record_target_mismatch');
  if (existing?.published_at) {
    await refreshPublishedXeroPdf(admin, reader, invoice, matched, queued, existing.id, enriched);
    await fillMissingInvoiceOdometer(admin, matched, invoice, existing.id);
    if (matched.jobId) await syncServiceCompletionCandidate(admin, { ...matched, jobId: matched.jobId }, invoice, existing.id);
    await setQueue(admin, queued, { status: 'imported', job_id: matched.jobId, record_id: existing.id, identifiers: enriched, reason: 'Invoice already imported.', completed_at: new Date().toISOString(), last_error_code: null });
    return { id: queued.id, status: 'imported', recordId: existing.id };
  }
  if (queued.xero_sync_previous_status === 'imported' || queued.record_id) {
    throw new Error('xero_saved_invoice_requires_review');
  }

  const pdf = await reader.pdf(invoiceId);
  const initialFingerprint=paymentPdfFingerprint(invoice);
  if (initialFingerprint) {
    const after=await reader.invoice(invoiceId);
    if (after.InvoiceID !== invoice.InvoiceID || after.Contact?.ContactID !== invoice.Contact?.ContactID || paymentPdfFingerprint(after) !== initialFingerprint) throw new Error('xero_invoice_revision_changed_retry');
  }
  const sha256 = await hexDigest(pdf);
  const recordId = existing?.id ?? crypto.randomUUID();
  if (!existing) {
    const odometer = await invoiceWorkshopReading(admin, matched, invoice);
    const { error: recordError } = await admin.from('vault_records').insert({
      id: recordId,
      job_id: matched.jobId,
      customer_id: matched.customerId,
      vehicle_id: matched.vehicleId,
      kind: 'invoice',
      title: matched.partsOnly ? `Parts-only invoice ${invoiceNumber}` : `Xero invoice ${invoiceNumber}`,
      notes: matched.partsOnly
        ? 'Original Xero parts-only invoice imported after protected customer and vehicle verification. No PSI workshop job was created.'
        : 'Original Xero invoice imported after protected customer, vehicle and PSI job verification.',
      occurred_on: occurredOn,
      ...odometer,
      amount_cents: invoiceAmountCents(invoice),
      currency: 'AUD',
      created_by: uuid(links[0]?.verified_by) ? links[0].verified_by : uuid(ownerId) ? ownerId : null,
      source: 'xero',
      source_reference: sourceReference,
    });
    if (recordError) throw new Error('xero_record_create_failed');
  }

  const { data: currentAsset, error: assetLookupError } = await admin.from('vault_assets').select('id,object_path').eq('record_id', recordId).eq('sha256', sha256).maybeSingle();
  if (assetLookupError) throw new Error('xero_asset_lookup_failed');
  const assetId = currentAsset?.id ?? crypto.randomUUID();
  const objectPath = currentAsset?.object_path ?? `${matched.customerId}/${matched.vehicleId}/${recordId}/${assetId}/original.pdf`;
  if (!currentAsset) {
    const { error: assetError } = await admin.from('vault_assets').insert({
      id: assetId,
      record_id: recordId,
      customer_id: matched.customerId,
      vehicle_id: matched.vehicleId,
      object_path: objectPath,
      mime_type: 'application/pdf',
      size_bytes: pdf.byteLength,
      sha256,
      caption: `Original Xero invoice ${invoiceNumber}`.slice(0, 300),
      ready: false,
      created_by: uuid(links[0]?.verified_by) ? links[0].verified_by : uuid(ownerId) ? ownerId : null,
    });
    if (assetError) throw new Error('xero_asset_create_failed');
  }
  const upload = await admin.storage.from('performance-vault').upload(objectPath, pdf, { contentType: 'application/pdf', cacheControl: '0', upsert: true });
  if (upload.error) throw new Error('xero_pdf_storage_failed');
  const assetReady = await admin.from('vault_assets').update({ ready: true }).eq('id', assetId);
  if (assetReady.error) throw new Error('xero_asset_publish_failed');
  const recordReady = await admin.from('vault_records').update({ published_at: new Date().toISOString() }).eq('id', recordId);
  if (recordReady.error) throw new Error('xero_record_publish_failed');
  if (initialFingerprint) enriched.pdfPaymentFingerprint=initialFingerprint;

  if (matched.jobId) await syncServiceCompletionCandidate(admin, { ...matched, jobId: matched.jobId }, invoice, recordId);

  await setQueue(admin, queued, {
    status: 'imported', job_id: matched.jobId, record_id: recordId,
    identifiers: enriched,
    reason: matched.partsOnly
      ? 'Original parts-only invoice PDF imported and published to the verified vehicle without creating a workshop job.'
      : 'Original invoice PDF imported and published to the verified vehicle.',
    completed_at: new Date().toISOString(), last_error_code: null,
  });
  return { id: queued.id, status: 'imported', recordId };
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const supabaseUrl = env('SUPABASE_URL');
  const serviceRoleKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = env('SUPABASE_ANON_KEY');
  const token = (request.headers.get('Authorization') ?? '').replace(/^Bearer\s+/iu, '');
  if (!supabaseUrl || !serviceRoleKey || !anonKey) return json({ error: 'server_configuration_unavailable' }, 503);
  if (!token) return json({ error: 'authentication_required' }, 401);

  let body: { action?: unknown; queueId?: unknown; limit?: unknown; cronToken?: unknown } = {};
  try { body = await request.json(); } catch { body = {}; }
  if (body.queueId !== undefined && !uuid(body.queueId)) return json({ error: 'invalid_queue_id' }, 400);
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const cronCall = token !== serviceRoleKey
    && body.action === 'process_queue'
    && body.queueId === undefined
    && typeof body.cronToken === 'string';
  const { data: cronVerified } = cronCall
    ? await admin.rpc('verify_service_reminder_cron_token', { p_token: body.cronToken })
    : { data: false };

  if (token !== serviceRoleKey && cronVerified !== true) {
    const user = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: identity } = await user.auth.getUser(token);
    if (!identity.user) return json({ error: 'owner_aal2_required' }, 403);
    const [{ data: claims }, { data: staff }] = await Promise.all([
      user.auth.getClaims(token),
      user.from('staff_members').select('role,status').eq('user_id', identity.user.id).maybeSingle(),
    ]);
    if (claims?.claims?.sub !== identity.user.id || claims.claims.aal !== 'aal2' || staff?.role !== 'owner' || staff.status !== 'active') {
      return json({ error: 'owner_aal2_required' }, 403);
    }
  }

  const limit = Math.min(10, Math.max(1, typeof body.limit === 'number' && Number.isFinite(body.limit) ? Math.trunc(body.limit) : 5));
  if (body.action === 'inspect_invoice') {
    if (!uuid(body.queueId)) return json({ error: 'invalid_queue_id' }, 400);
    try { return json(await inspectInvoice(admin, body.queueId)); }
    catch (error) { return json({ error: errorCode(error) }); }
  }
  if (body.action === 'health_check') {
    const tenantId = env('XERO_TENANT_ID');
    if (!uuid(tenantId)) return json({ connected: false, error: 'xero_configuration_required' }, 503);
    try {
      const { accessToken } = await refreshedAccess(admin, tenantId);
      await verifyXeroAccess(accessToken, tenantId);
      return json({ connected: true });
    } catch (error) {
      return json({ connected: false, error: errorCode(error) }, 503);
    }
  }
  const { data: queued, error: queueError } = await admin.rpc('claim_xero_invoice_sync', { p_limit: limit, p_queue_id: body.queueId ?? null });
  if (queueError) return json({ error: 'xero_queue_unavailable' }, 500);

  const results = [];
  for (const claimed of (queued ?? []) as QueueRow[]) {
    try {
      results.push(await importInvoice(admin, claimed as QueueRow));
    } catch (error) {
      const code = errorCode(error);
      if (code === 'xero_queue_update_failed') { results.push({ id: claimed.id, status: 'superseded' }); continue; }
      const delay = Math.min(60, 2 ** Math.min(5, Number(claimed.attempt_count))) * 60_000;
      const previous = claimed.xero_sync_previous_status;
      const revisionReview = code === 'xero_invoice_revision_total_mismatch' || (code === 'xero_revision_source_pdf_unchanged_retry' && Number(claimed.attempt_count) >= 3);
      if (revisionReview) {
        await setQueue(admin, claimed, { status: 'needs_review', reason: code, last_error_code: null });
        results.push({ id: claimed.id, status: 'needs_review', errorCode: code });
        continue;
      }
      const savedMismatch = code === 'xero_saved_record_target_mismatch' || code === 'xero_saved_invoice_requires_review'
        || /^xero_published_invoice_[a-z_]+_requires_review$/u.test(code);
      await setQueue(admin, claimed, { status: savedMismatch ? 'needs_review' : ['imported','waiting_for_customer'].includes(previous ?? '') ? previous : 'failed',
        reason: savedMismatch ? code : claimed.reason ?? 'Secure Xero import will retry.', last_error_code: code, available_at: new Date(Date.now() + delay).toISOString() });
      results.push({ id: claimed.id, status: 'failed', errorCode: code });
    }
  }
  if (body.queueId === undefined && results.some(result => result.status !== 'failed')) {
    // Drain deliveries received during a lease, without retrying delayed failures.
    EdgeRuntime.waitUntil(fetch(`${supabaseUrl}/functions/v1/process-xero-imports`, {
      method: 'POST', headers: { Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit }),
    }).then(response => response.body?.cancel()).catch(() => undefined));
  }
  return json({ processed: results.length, results });
});
