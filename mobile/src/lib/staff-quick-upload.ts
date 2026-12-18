import * as Crypto from 'expo-crypto';
import type { DocumentPickerAsset } from 'expo-document-picker';
import { australianDateToIso, todayAustralianDate } from '@/lib/australian-date';
import { loadVaultAssets, loadVaultRecords, vaultClient, type VaultAsset, type VaultRecord, type WorkshopJob } from '@/lib/performance-plus';
import { prepareWorkshopAttachment, ensureWorkshopAttachmentObject } from '@/lib/staff-photo-upload';
import { requireAal2StaffActor } from '@/lib/staff-record-publishing';
import type { StaffPortalSnapshot } from '@/lib/staff-portal';
import { getSupabaseClient } from '@/lib/supabase';
import { readUploadBytes } from '@/lib/upload-file-bytes';

export type QuickVehicle = { customerId: string; vehicleId: string };
export type QuickKind = 'media' | 'document' | 'service';
export type QuickFiles = { media: DocumentPickerAsset[]; document: DocumentPickerAsset[] };
export type QuickDraft = { id: string; job: WorkshopJob; records: VaultRecord[]; assets: VaultAsset[] };
export type QuickVisit = { key: string; job: WorkshopJob | null; records: VaultRecord[] };

const kinds: QuickKind[] = ['media', 'document', 'service'];
const titles = { media: 'Workshop photos', document: 'Workshop documents', service: 'Customer note' } as const;
const prefix = 'portal-quick:';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BYTES = 40 * 1024 * 1024;
export const MAX_QUICK_FILES = 50;

export function quickVehicleMatches(snapshot: StaffPortalSnapshot, query: string, matchingJobs: WorkshopJob[] = []) {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const compact = text.replace(/[^a-z0-9]/g, '');
  return snapshot.vehicles.flatMap(vehicle => {
    const customer = snapshot.customers.find(item => item.user_id === vehicle.customer_id);
    if (!customer || vehicle.archived_at) return [];
    const bookingMatch = snapshot.bookings.some(booking => booking.customer_id === customer.user_id && booking.vehicle_id === vehicle.id && booking.id.toLowerCase().startsWith(text));
    const job = matchingJobs.find(item => item.customer_id === customer.user_id && item.vehicle_id === vehicle.id);
    const rego = vehicle.registration.toLowerCase().replace(/[^a-z0-9]/g, '');
    const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email;
    const description = [name, customer.email, vehicle.year, vehicle.make, vehicle.model, vehicle.registration].join(' ').toLowerCase();
    if (!(compact && rego.includes(compact)) && !description.includes(text) && !bookingMatch && !job) return [];
    return [{ vehicle, customer, name, job, exact: Boolean(compact && rego === compact) }];
  }).sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, 8);
}

export async function searchQuickJobs(reference: string): Promise<WorkshopJob[]> {
  const text = reference.trim();
  if (!/^[a-z0-9][a-z0-9 -]{2,79}$/i.test(text)) return [];
  const { data, error } = await vaultClient().from('workshop_jobs').select('*').ilike('reference', text + '%').limit(8);
  if (error) throw error;
  return data ?? [];
}

export async function loadQuickJobs(target: QuickVehicle, exact: { jobId?: string; bookingId?: string } = {}) {
  let query = vaultClient().from('workshop_jobs').select('*').eq('customer_id', target.customerId).eq('vehicle_id', target.vehicleId);
  if (exact.jobId) query = query.eq('id', exact.jobId);
  if (exact.bookingId) query = query.eq('booking_request_id', exact.bookingId);
  if (!exact.jobId && !exact.bookingId) query = query.lte('job_date', australianDateToIso(todayAustralianDate())!);
  const { data, error } = await query.order('job_date', { ascending: false }).limit(40);
  if (error) throw error;
  return data ?? [];
}

function batchPart(record: VaultRecord) {
  const ref = record.source_reference?.split(':');
  if (record.source !== 'staff' || ref?.length !== 4 || ref[0] + ':' !== prefix || !uuid.test(ref[1]) || ref[2] !== record.kind || !kinds.includes(ref[2] as QuickKind) || !/^\d{1,2}$/.test(ref[3])) return null;
  const count = Number(ref[3]);
  if (count > MAX_QUICK_FILES || (record.kind === 'service' ? count !== 0 : count < 1)) return null;
  return { id: ref[1], count, kind: ref[2] as QuickKind };
}

export function quickDraftNeedsAttention(draft: QuickDraft) {
  return !draft.records.length || draft.records.some(record => {
    const part = batchPart(record);
    const assets = draft.assets.filter(asset => asset.record_id === record.id);
    return !part || assets.length !== part.count || assets.some(asset => !asset.ready)
      || (part.kind === 'service' && !record.notes.trim());
  });
}

export function quickDraftCounts(draft: QuickDraft, kind: QuickKind) {
  const record = draft.records.find(item => item.kind === kind);
  if (!record) return { expected: 0, ready: 0 };
  return { expected: batchPart(record)?.count ?? 0, ready: draft.assets.filter(item => item.record_id === record.id && item.ready).length };
}

async function verifiedJob(job: WorkshopJob) {
  const target = { customerId: job.customer_id, vehicleId: job.vehicle_id };
  const [vehicle, jobs] = await Promise.all([
    getSupabaseClient().from('customer_vehicles').select('id').eq('id', target.vehicleId).eq('customer_id', target.customerId).is('archived_at', null).maybeSingle(),
    loadQuickJobs(target, { jobId: job.id, bookingId: job.booking_request_id ?? undefined }),
  ]);
  if (vehicle.error || !vehicle.data || !jobs[0]) throw new Error('Reopen the verified vehicle and visit before continuing.');
  return jobs[0];
}

async function getBatchRecords(id: string, actor: string) {
  if (!uuid.test(id)) throw new Error('Choose a valid upload draft.');
  const { data, error } = await vaultClient().from('vault_records').select('*').eq('source', 'staff').eq('created_by', actor).like('source_reference', prefix + id + ':%');
  if (error) throw error;
  return data ?? [];
}

async function getAssets(records: VaultRecord[]) {
  if (!records.length) return [];
  const { data, error } = await vaultClient().from('vault_assets').select('*').in('record_id', records.map(record => record.id));
  if (error) throw error;
  return data ?? [];
}

async function checkedDraft(id: string, job: WorkshopJob, records: VaultRecord[]): Promise<QuickDraft> {
  if (records.some(record => batchPart(record)?.id !== id || record.job_id !== job.id || record.customer_id !== job.customer_id || record.vehicle_id !== job.vehicle_id)
    || new Set(records.map(record => record.kind)).size !== records.length) throw new Error('This draft belongs to a different vehicle or visit.');
  const assets = await getAssets(records);
  if (assets.some(asset => asset.customer_id !== job.customer_id || asset.vehicle_id !== job.vehicle_id)) throw new Error('The draft contains a mismatched attachment.');
  return { id, job, records, assets };
}

async function fileDigest(file: DocumentPickerAsset) {
  if (file.size && file.size > MAX_BYTES) throw new Error('Choose files smaller than 40 MB.');
  const bytes = await readUploadBytes(file.uri);
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error('Choose a readable file smaller than 40 MB.');
  return Array.from(new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes)), value => value.toString(16).padStart(2, '0')).join('');
}

async function uniqueFiles(files: DocumentPickerAsset[]) {
  if (files.length > MAX_QUICK_FILES) throw new Error('Choose up to 50 files in each category.');
  const chosen = new Map<string, DocumentPickerAsset>();
  for (const file of files) {
    const digest = await fileDigest(file);
    if (!chosen.has(digest)) chosen.set(digest, file);
  }
  return chosen;
}

async function reserveAsset(record: VaultRecord, actor: string, prepared: Awaited<ReturnType<typeof prepareWorkshopAttachment>>, file: DocumentPickerAsset) {
  const id = Crypto.randomUUID();
  const base = record.customer_id + '/' + record.vehicle_id + '/' + record.id + '/' + id;
  const { data, error } = await vaultClient().from('vault_assets').insert({
    id, record_id: record.id, customer_id: record.customer_id, vehicle_id: record.vehicle_id,
    object_path: base + (prepared.mime === 'application/pdf' ? '/original.pdf' : '/original.jpg'),
    thumbnail_path: prepared.thumb ? base + '/thumb.jpg' : null, created_by: actor,
    mime_type: prepared.mime, size_bytes: prepared.bytes.byteLength, caption: file.name.slice(0, 300),
    sha256: prepared.digest, source_sha256: prepared.sourceSha, visual_signature: prepared.visual,
  }).select('*').single();
  if (error?.code === '23505') {
    const { data: existing, error: lookupError } = await vaultClient().from('vault_assets').select('*')
      .eq('record_id', record.id).eq('sha256', prepared.digest).maybeSingle();
    if (lookupError) throw lookupError;
    if (existing?.source_sha256 === prepared.sourceSha && existing.customer_id === record.customer_id && existing.vehicle_id === record.vehicle_id) return existing;
  }
  if (error) throw error;
  return data;
}

export async function saveQuickUpload(input: { id: string; job: WorkshopJob; files: QuickFiles; note: string }, progress: (message: string) => void) {
  const actor = await requireAal2StaffActor();
  const job = await verifiedJob(input.job);
  let records = await getBatchRecords(input.id, actor);
  if (records.length && records.every(record => record.published_at)) return checkedDraft(input.id, job, records);
  const note = input.note.trim();
  if (note.length > 4000) throw new Error('Keep the note within 4,000 characters.');
  progress('Checking selected files…');
  const selected = { media: await uniqueFiles(input.files.media), document: await uniqueFiles(input.files.document) };
  if (!records.length) {
    const counts = { media: selected.media.size, document: selected.document.size, service: 0 };
    const present = kinds.filter(kind => kind === 'service' ? note : counts[kind]);
    if (!present.length) throw new Error('Add a photo, PDF or note first.');
    const { data, error } = await vaultClient().from('vault_records').insert(present.map(kind => ({
      job_id: job.id, customer_id: job.customer_id, vehicle_id: job.vehicle_id, kind,
      title: titles[kind], notes: kind === 'service' ? note : '', occurred_on: job.job_date,
      source: 'staff', source_reference: prefix + input.id + ':' + kind + ':' + counts[kind], created_by: actor,
    }))).select('*');
    if (error && error.code !== '23505') throw error;
    records = error ? await getBatchRecords(input.id, actor) : data ?? [];
    if (!records.length) throw new Error('The draft could not be saved. Try again.');
  }
  const draft = await checkedDraft(input.id, job, records);
  if (records.some(record => record.published_at)) throw new Error('This batch has already been published. Open it in Records.');
  const savedNote = records.find(record => record.kind === 'service');
  if (savedNote && savedNote.notes !== note) {
    if (!note) throw new Error('Enter a note before saving this draft.');
    const { data, error } = await vaultClient().from('vault_records').update({ notes: note })
      .eq('id', savedNote.id).eq('created_by', actor).is('published_at', null).select('*').single();
    if (error) throw error;
    records = records.map(record => record.id === data.id ? data : record);
  }

  for (const kind of ['media', 'document'] as const) {
    const record = records.find(item => item.kind === kind);
    if (!selected[kind].size) continue;
    if (!record) throw new Error('Open a new batch to add another category.');
    const part = batchPart(record)!;
    const assets = draft.assets.filter(asset => asset.record_id === record.id);
    const unreserved = [...selected[kind].keys()].filter(digest => !assets.some(asset => asset.source_sha256 === digest));
    if (assets.length + unreserved.length > part.count) throw new Error('Choose the original unfinished files. Saved files are already attached.');
    for (const [digest, file] of selected[kind]) {
      let asset = assets.find(existing => existing.source_sha256 === digest);
      if (asset?.ready) continue;
      progress('Uploading ' + file.name + '…');
      const prepared = await prepareWorkshopAttachment(file);
      if (prepared.sourceSha !== digest || (kind === 'document' ? prepared.mime !== 'application/pdf' : prepared.mime !== 'image/jpeg')) {
        throw new Error(kind === 'document' ? 'Choose a valid PDF from Files.' : 'Choose an image from your camera or photo library.');
      }
      asset ??= await reserveAsset(record, actor, prepared, file);
      if (asset.sha256 !== prepared.digest) throw new Error('The file differs from the saved draft. Select the original again.');
      if (asset.ready) continue;
      await ensureWorkshopAttachmentObject(asset.object_path, prepared.bytes, prepared.mime);
      if (prepared.thumb && asset.thumbnail_path) await ensureWorkshopAttachmentObject(asset.thumbnail_path, prepared.thumb, 'image/jpeg');
      const { data, error } = await vaultClient().from('vault_assets').update({ ready: true }).eq('id', asset.id).eq('record_id', record.id).select('id').single();
      if (error || !data) throw error ?? new Error('The file could not be marked ready.');
    }
  }
  return checkedDraft(input.id, job, records);
}

export async function publishQuickUpload(draft: QuickDraft) {
  const actor = await requireAal2StaffActor();
  const job = await verifiedJob(draft.job);
  const current = await checkedDraft(draft.id, job, await getBatchRecords(draft.id, actor));
  if (quickDraftNeedsAttention(current)) throw new Error('Finish the pending files before publishing this draft.');
  const pending = current.records.filter(record => !record.published_at);
  if (pending.length) {
    const { error } = await vaultClient().from('vault_records').update({ published_at: new Date().toISOString() })
      .in('id', pending.map(record => record.id)).eq('created_by', actor)
      .eq('customer_id', job.customer_id).eq('vehicle_id', job.vehicle_id).eq('job_id', job.id).is('published_at', null);
    if (error) throw error;
  }
  const confirmed = await getBatchRecords(draft.id, actor);
  if (confirmed.length !== current.records.length || confirmed.some(record => !record.published_at)) throw new Error('Publication could not be confirmed. Reopen the draft and check again.');
}

export async function openQuickDraft(id: string, job: WorkshopJob) {
  const actor = await requireAal2StaffActor();
  const verified = await verifiedJob(job);
  const records = await getBatchRecords(id, actor);
  if (!records.length) throw new Error('This draft is unavailable.');
  return checkedDraft(id, verified, records);
}

async function jobsFor(records: VaultRecord[]) {
  const ids = [...new Set(records.flatMap(record => record.job_id ? [record.job_id] : []))];
  if (!ids.length) return new Map<string, WorkshopJob>();
  const { data, error } = await vaultClient().from('workshop_jobs').select('*').in('id', ids);
  if (error) throw error;
  return new Map((data ?? []).map(job => [job.id, job]));
}

export async function loadQuickDrafts(target?: QuickVehicle): Promise<QuickDraft[]> {
  const actor = await requireAal2StaffActor();
  let query = vaultClient().from('vault_records').select('*').eq('source', 'staff').eq('created_by', actor)
    .like('source_reference', prefix + '%').is('published_at', null);
  if (target) query = query.eq('customer_id', target.customerId).eq('vehicle_id', target.vehicleId);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(90);
  if (error) throw error;
  const records = data ?? [];
  const [jobs, assets] = await Promise.all([jobsFor(records), getAssets(records)]);
  const batches = new Map<string, QuickDraft>();
  for (const record of records) {
    const part = batchPart(record);
    const job = record.job_id && jobs.get(record.job_id);
    if (!part || !job || record.customer_id !== job.customer_id || record.vehicle_id !== job.vehicle_id) continue;
    const batch = batches.get(part.id) ?? { id: part.id, job, records: [], assets: [] };
    if (batch.job.id !== job.id) continue;
    batch.records.push(record);
    batch.assets.push(...assets.filter(asset => asset.record_id === record.id && asset.customer_id === job.customer_id && asset.vehicle_id === job.vehicle_id));
    batches.set(part.id, batch);
  }
  return [...batches.values()];
}

export async function loadQuickVisits(target?: QuickVehicle): Promise<QuickVisit[]> {
  const data = target ? (await loadVaultRecords(target.vehicleId)).filter(record => record.customer_id === target.customerId)
    : await vaultClient().from('vault_records').select('*').is('invoice_canonical_id', null).not('published_at', 'is', null)
      .order('published_at', { ascending: false }).limit(60).then(result => {
        if (result.error) throw result.error;
        return result.data ?? [];
      });
  const jobs = await jobsFor(data);
  const grouped = new Map<string, QuickVisit>();
  for (const record of data) {
    const storedJob = record.job_id ? jobs.get(record.job_id) : null;
    const job = storedJob && storedJob.customer_id === record.customer_id && storedJob.vehicle_id === record.vehicle_id ? storedJob : null;
    const key = job?.id ?? record.id;
    const entry = grouped.get(key) ?? { key, job, records: [] };
    entry.records.push(record);
    grouped.set(key, entry);
  }
  return [...grouped.values()];
}

export async function loadQuickRecordFiles(record: VaultRecord) {
  return loadVaultAssets(record.id, record.kind === 'invoice' ? record : undefined);
}
