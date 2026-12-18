import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '@/lib/supabase';

export const PERFORMANCE_PRICING = Object.freeze({ monthly: 999, annual: 9900, currency: 'AUD' });
export const VAULT_KINDS = ['invoice', 'media', 'dyno', 'service', 'document', 'modification'] as const;
export type VaultKind = typeof VAULT_KINDS[number];
export type ReportKind = VaultKind | 'recommendation';
export type ReportSection = Exclude<ReportKind, 'modification'>;
export const REPORT_KINDS: ReportSection[] = ['service', 'recommendation', 'dyno', 'invoice', 'media', 'document'];
export const REPORT_LABELS: Record<ReportSection, string> = {
  service: 'Service & Repair History', recommendation: 'Recommended Work',
  dyno: 'Dyno Results & Graphs', invoice: 'Invoices', media: 'Workshop Photos',
  document: 'Documents & DTCs',
};
export const PUBLISHABLE_VAULT_KINDS: VaultKind[] = ['service', 'dyno', 'invoice', 'media', 'document'];
export const VAULT_LABELS: Record<VaultKind, string> = { invoice: 'Invoices', media: 'Workshop Photos', dyno: 'Dyno Results & Graphs', service: 'Service & Repair History', document: 'Documents & DTCs', modification: 'Documents & DTCs' };
export function recordMatchesReportSection(recordKind: ReportKind, section: ReportSection) {
  return section === 'document' ? recordKind === 'document' || recordKind === 'modification' : recordKind === section;
}
export function reportSectionCount(counts: Partial<Record<ReportKind, number>>, section: ReportSection) {
  return (counts[section] ?? 0) + (section === 'document' ? counts.modification ?? 0 : 0);
}
export type VaultRecord = {
  invoice_canonical_id?: string | null;
  odometer_km?: number | null; odometer_recorded_on?: string | null;
  id: string; customer_id: string; vehicle_id: string; job_id: string | null; kind: ReportKind;
  title: string; notes: string; occurred_on: string; power_kw: number | null; torque_nm: number | null;
  run_stage: 'before' | 'after' | 'baseline' | null; amount_cents: number | null; currency: string;
  published_at: string | null; created_at: string; created_by: string | null; source: string; source_reference: string | null;
};
export type VaultAsset = {
  id: string; record_id: string; customer_id: string; vehicle_id: string; object_path: string;
  thumbnail_path: string | null; mime_type: string; size_bytes: number; sha256: string; caption: string;
  phase: 'before' | 'progress' | 'after' | null; ready: boolean; created_at: string; created_by: string | null;
  source_sha256?: string | null; visual_signature?: string | null;
};
export type WorkshopJob = { id: string; customer_id: string; vehicle_id: string; booking_request_id: string | null; reference: string; title: string; job_date: string; created_at: string; created_by: string | null };
export type ServiceCompletionCandidate = {
  id: string; booking_request_id: string; job_id: string; customer_id: string; vehicle_id: string;
  source_record_id: string | null; invoice_number: string; invoice_status: 'AUTHORISED' | 'PAID';
  suggested_completed_date: string; suggested_summary: string; state: 'pending' | 'completed';
  created_at: string; updated_at: string;
};
export type VaultImportQueue = {
  id: string; source: string; source_key: string; status: string; identifiers: Record<string, unknown>;
  job_id: string | null; record_id: string | null; reason: string; attempt_count: number;
  last_error_code: string | null; created_at: string; updated_at: string;
};
export type VaultOverview = { plan: 'free' | 'history_import' | 'performance_plus'; counts: Partial<Record<ReportKind, number>>; expires_at: string | null; is_permanent: boolean; is_trial: boolean; trial_days: number; status?: 'active' | 'trial' | 'permanent' | 'expired' | 'free'; history_import_access?: boolean; server_time?: string };
type Table<T> = { Row: T; Insert: Partial<T>; Update: Partial<T>; Relationships: [] };
type VaultDatabase = { public: { Tables: {
  vault_records: Table<VaultRecord>; vault_assets: Table<VaultAsset>; workshop_jobs: Table<WorkshopJob>;
  service_completion_candidates: Table<ServiceCompletionCandidate>;
  vault_updates: Table<{ job_id: string; customer_id: string; vehicle_id: string; updated_at: string; record_count: number }>;
  vehicle_display_preferences: Table<{ vehicle_id: string; customer_id: string; illustration_id: string }>;
  vault_import_queue: Table<VaultImportQueue>;
}; Views: Record<never, never>; Functions: {
  performance_vault_overview: { Args: { p_vehicle_id: string }; Returns: VaultOverview };
  performance_account_status: { Args: Record<string, never>; Returns: VaultOverview };
  grant_performance_beta: { Args: { p_customer_id: string; p_days: number }; Returns: undefined };
  xero_connection_status: { Args: Record<string, never>; Returns: { tenant_id: string; connected_at: string; updated_at: string }[] };
  xero_connection_candidates: { Args: Record<string, never>; Returns: { tenant_id: string; tenant_name: string }[] };
  confirm_xero_organisation: { Args: { p_tenant_id: string }; Returns: undefined };
  confirm_xero_import_match: { Args: { p_queue_id: string; p_customer_id: string; p_job_id: string }; Returns: undefined };
  confirm_xero_parts_only_import: { Args: { p_queue_id: string; p_customer_id: string; p_vehicle_id: string }; Returns: undefined };
  queue_xero_import_for_customer_account: { Args: { p_queue_id: string; p_workshop_contact_id: string; p_workshop_vehicle_id: string }; Returns: Record<string, unknown> };
  queue_xero_import_for_customer_account_confirmed: { Args: { p_queue_id: string; p_workshop_contact_id: string; p_workshop_vehicle_id: string }; Returns: Record<string, unknown> };
  create_xero_waiting_customer: { Args: { p_queue_id: string; p_display_name: string; p_email: string; p_mobile: string; p_registration: string; p_year: number; p_make: string; p_model: string }; Returns: Record<string, unknown> };
  save_xero_waiting_workspace: { Args: { p_queue_id: string; p_workshop_contact_id?: string; p_workshop_vehicle_id?: string; p_details?: { name: string; email: string; mobile: string; registration: string; year: number; make: string; model: string }; p_create_workspace: boolean; p_xero_contact_id?: string }; Returns: Record<string, unknown> };
  ignore_xero_import: { Args: { p_queue_id: string }; Returns: undefined };
}; Enums: Record<never, never>; CompositeTypes: Record<never, never> } };
// Same authenticated connection and RLS boundary as the existing app.
export function vaultClient() { return getSupabaseClient() as unknown as SupabaseClient<VaultDatabase>; }
export async function loadVaultOverview(vehicleId?: string) {
  const { data, error } = vehicleId
    ? await vaultClient().rpc('performance_vault_overview', { p_vehicle_id: vehicleId })
    : await vaultClient().rpc('performance_account_status', {});
  if (error) throw error;
  return data;
}
export async function loadVaultRecords(vehicleId: string) {
  const { data, error } = await vaultClient().from('vault_records').select('*').eq('vehicle_id', vehicleId).is('invoice_canonical_id', null).not('published_at', 'is', null).order('occurred_on', { ascending: false }).limit(200);
  if (error) throw error;
  const legacy = await getSupabaseClient().from('invoices').select('*').eq('vehicle_id', vehicleId).is('archived_at', null).order('invoice_date', { ascending: false }).limit(200);
  if (legacy.error) throw legacy.error;
  const invoices: VaultRecord[] = (legacy.data ?? []).map(i => ({ id: `legacy:${i.id}`, customer_id: i.customer_id, vehicle_id: i.vehicle_id, job_id: '', kind: 'invoice', title: i.invoice_number, notes: i.summary, odometer_km: i.odometer_km, odometer_recorded_on: i.odometer_recorded_on, occurred_on: i.invoice_date, power_kw: null, torque_nm: null, run_stage: null, amount_cents: i.amount_cents, currency: i.currency, published_at: i.created_at, created_at: i.created_at, created_by: i.created_by, source: i.record_source, source_reference: i.id }));
  const client = getSupabaseClient();
  const [dyno, repairs, recommendations, documents] = await Promise.all([
    client.from('dyno_records').select('*').eq('vehicle_id', vehicleId).is('archived_at', null).order('tested_at', { ascending: false }),
    client.from('repair_records').select('*').eq('vehicle_id', vehicleId).is('archived_at', null).order('repair_date', { ascending: false }),
    client.from('recommended_work').select('*').eq('vehicle_id', vehicleId).is('archived_at', null).order('created_at', { ascending: false }),
    client.from('vehicle_files').select('*').eq('vehicle_id', vehicleId).eq('file_kind', 'repair_document').is('archived_at', null).order('created_at', { ascending: false }),
  ]);
  if (dyno.error || repairs.error || recommendations.error || documents.error) throw dyno.error ?? repairs.error ?? recommendations.error ?? documents.error;
  const base = { job_id: '', power_kw: null, torque_nm: null, run_stage: null, amount_cents: null, currency: 'AUD', source_reference: null };
  const results: VaultRecord[] = (dyno.data ?? []).map(d => ({
    ...base, id: 'dyno:' + d.id, customer_id: d.customer_id, vehicle_id: d.vehicle_id, kind: 'dyno',
    title: 'Hub dyno', notes: [d.fuel, d.notes].filter(Boolean).join(' · '), occurred_on: d.tested_at,
    power_kw: d.power_kw_at_hubs, torque_nm: d.torque_nm_at_hubs, published_at: d.created_at,
    created_at: d.created_at, created_by: d.created_by, source: d.record_source,
  }));
  const history: VaultRecord[] = (repairs.data ?? []).map(r => ({
    ...base, id: 'repair:' + r.id, customer_id: r.customer_id, vehicle_id: r.vehicle_id, kind: 'service',
    title: r.title, notes: [r.odometer_km == null ? null : r.odometer_km.toLocaleString('en-AU') + ' km', r.notes].filter(Boolean).join(' · '),
    occurred_on: r.repair_date, published_at: r.created_at, created_at: r.created_at, created_by: r.created_by, source: r.record_source,
  }));
  const future: VaultRecord[] = (recommendations.data ?? []).map(r => ({
    ...base, id: 'recommendation:' + r.id, customer_id: r.customer_id, vehicle_id: r.vehicle_id, kind: 'recommendation',
    title: r.title, notes: [r.status.replaceAll('_', ' '), r.timing, r.notes].filter(Boolean).join(' · '),
    occurred_on: r.created_at.slice(0, 10), published_at: r.created_at, created_at: r.created_at,
    created_by: r.created_by, source: r.record_source,
  }));
  const supportingFiles: VaultRecord[] = (documents.data ?? []).map(f => ({
    ...base, id: 'document:' + f.id, customer_id: f.customer_id, vehicle_id: f.vehicle_id, kind: 'document',
    title: 'Vehicle document', notes: 'Previously uploaded vehicle paperwork.', occurred_on: f.created_at.slice(0, 10),
    published_at: f.created_at, created_at: f.created_at, created_by: f.created_by, source: f.record_source,
  }));
  return [...data ?? [], ...invoices, ...results, ...history, ...future, ...supportingFiles].sort((a, b) => b.occurred_on.localeCompare(a.occurred_on));
}
export async function loadVaultAssets(recordId: string, invoiceOwner?: Pick<VaultRecord, 'customer_id' | 'vehicle_id'>) {
  if (recordId.startsWith('document:')) {
    const { data: f, error } = await getSupabaseClient().from('vehicle_files').select('*')
      .eq('id', recordId.slice(9)).eq('file_kind', 'repair_document').is('archived_at', null).maybeSingle();
    if (error) throw error;
    return f ? [{ id: 'legacy:' + f.id, record_id: recordId, customer_id: f.customer_id,
      vehicle_id: f.vehicle_id, object_path: f.object_path, thumbnail_path: null, mime_type: f.mime_type,
      size_bytes: f.file_size_bytes, sha256: '', caption: 'Vehicle document', phase: null, ready: true,
      created_at: f.created_at, created_by: f.created_by }] as VaultAsset[] : [];
  }
  if (recordId.startsWith('repair:') || recordId.startsWith('recommendation:')) return [];
  if (recordId.startsWith('dyno:')) {
    const { data, error } = await getSupabaseClient().from('vehicle_files').select('*')
      .eq('dyno_record_id', recordId.slice(5)).is('archived_at', null);
    if (error) throw error;
    return (data ?? []).map(f => ({ id: 'legacy:' + f.id, record_id: recordId, customer_id: f.customer_id,
      vehicle_id: f.vehicle_id, object_path: f.object_path, thumbnail_path: null, mime_type: f.mime_type,
      size_bytes: f.file_size_bytes, sha256: '', caption: 'Dyno graph', phase: null, ready: true,
      created_at: f.created_at, created_by: f.created_by })) as VaultAsset[];
  }
  if (recordId.startsWith('legacy:')) {
    const { data, error } = await getSupabaseClient().from('vehicle_files').select('*').eq('invoice_id', recordId.slice(7)).is('archived_at', null);
    if (error) throw error;
    return (data ?? []).map(f => ({ id: `legacy:${f.id}`, record_id: recordId, customer_id: f.customer_id, vehicle_id: f.vehicle_id, object_path: f.object_path, thumbnail_path: null, mime_type: f.mime_type, size_bytes: f.file_size_bytes, sha256: '', caption: 'PSI invoice', phase: null, ready: true, created_at: f.created_at, created_by: f.created_by })) as VaultAsset[];
  }
  let ids = [recordId];
  if (invoiceOwner) {
    const aliases = await vaultClient().from('vault_records').select('id')
      .eq('customer_id', invoiceOwner.customer_id).eq('vehicle_id', invoiceOwner.vehicle_id)
      .eq('kind', 'invoice').eq('invoice_canonical_id', recordId).not('published_at', 'is', null);
    if (aliases.error) throw aliases.error;
    ids = [...ids, ...(aliases.data ?? []).map(r => r.id)];
  }
  const { data, error } = await vaultClient().from('vault_assets').select('*').in('record_id', ids).eq('ready', true).order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(asset => invoiceOwner && ids.length > 1
    ? { ...asset, caption: `${asset.record_id === recordId ? 'Current invoice' : 'Earlier file'} · ${asset.caption || 'Invoice PDF'}` }
    : asset);
}
export function aud(cents: number) { return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100) + ' AUD'; }
