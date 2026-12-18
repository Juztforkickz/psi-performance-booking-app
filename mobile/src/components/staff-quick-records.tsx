import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { PrivateVaultThumbnail } from '@/components/private-vault-thumbnail';
import { StaffModal } from '@/components/staff-modal';
import { shortDate } from '@/components/staff-quick-upload';
import { FormInput, PrimaryButton } from '@/components/ui';
import { colors } from '@/constants/brand';
import { australianDateToIso, todayAustralianDate } from '@/lib/australian-date';
import type { VaultAsset, VaultRecord, WorkshopJob } from '@/lib/performance-plus';
import type { StaffPortalSnapshot } from '@/lib/staff-portal';
import {
  loadQuickDrafts, loadQuickRecordFiles, loadQuickVisits, quickDraftNeedsAttention,
  quickVehicleMatches, searchQuickJobs, type QuickDraft, type QuickVehicle, type QuickVisit,
} from '@/lib/staff-quick-upload';
import { getSupabaseClient } from '@/lib/supabase';

export type QuickView = 'recent' | 'drafts' | 'attention';
type QuickFilter = 'all' | 'media' | 'documents' | 'notes';
type OpenVehicle = (target: QuickVehicle, visit?: { jobId?: string; bookingId?: string }) => void;
type Icon = keyof typeof Ionicons.glyphMap;

export function StaffVehicleFinder({ snapshot, previewMode, onOpen }: {
  snapshot: StaffPortalSnapshot; previewMode: boolean; onOpen: OpenVehicle;
}) {
  const [query, setQuery] = useState('');
  const [jobResult, setJobResult] = useState<{ query: string; jobs: WorkshopJob[]; failed: boolean } | null>(null);
  useEffect(() => {
    if (previewMode || query.trim().length < 3) return;
    let current = true;
    const timer = setTimeout(() => {
      void searchQuickJobs(query).then(jobs => { if (current) setJobResult({ query, jobs, failed: false }); })
        .catch(() => { if (current) setJobResult({ query, jobs: [], failed: true }); });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [previewMode, query]);
  const currentResult = jobResult?.query === query ? jobResult : null;
  const matches = quickVehicleMatches(snapshot, query, currentResult?.jobs);
  return <View style={styles.stack}>
    <View style={styles.search}>
      <Ionicons name="search-outline" size={22} color={colors.accent} />
      <FormInput accessibilityLabel="Search rego, customer name or job reference" value={query} onChangeText={setQuery}
        style={styles.input} autoCapitalize="none" autoCorrect={false} returnKeyType="search" placeholder="Search rego, name or job" />
    </View>
    {matches.map(({ vehicle, customer, name, job }) => <QuickRow key={vehicle.id} icon="car-sport-outline"
      title={vehicle.registration || vehicle.make + ' ' + vehicle.model}
      description={[vehicle.make + ' ' + vehicle.model, name, job?.reference].filter(Boolean).join(' · ')}
      onPress={() => onOpen({ vehicleId: vehicle.id, customerId: customer.user_id }, job ? { jobId: job.id } : undefined)} />)}
    {query.trim() && !matches.length ? <Text style={styles.copy}>No matching vehicles. Check the rego, owner or job reference.</Text> : null}
    {currentResult?.failed ? <Text style={styles.copy}>Job reference search is unavailable. You can still search by rego or customer.</Text> : null}
  </View>;
}

export function StaffTodayJobs({ snapshot, previewMode, onOpen, onDrafts }: {
  snapshot: StaffPortalSnapshot; previewMode: boolean; onOpen: OpenVehicle; onDrafts: () => void;
}) {
  const today = australianDateToIso(todayAustralianDate());
  const live = snapshot.bookings.filter(booking => !booking.archived_at && ['confirmed', 'completed'].includes(booking.state) && booking.approved_date?.slice(0, 10) === today);
  const bookings = (previewMode && !live.length ? snapshot.bookings.slice(0, 1) : live).flatMap(booking => {
    const vehicle = snapshot.vehicles.find(item => item.id === booking.vehicle_id && item.customer_id === booking.customer_id && !item.archived_at);
    const customer = snapshot.customers.find(item => item.user_id === booking.customer_id);
    return vehicle && customer ? [{ booking, vehicle, customer }] : [];
  });
  return <View style={styles.stack}>
    <Text accessibilityRole="header" style={styles.heading}>Today’s jobs</Text>
    {bookings.slice(0, 4).map(({ booking, vehicle, customer }) => <View key={booking.id} style={styles.card}>
      <View style={styles.plate}>
        <Ionicons name="build-outline" size={22} color={colors.accent} />
        <View style={styles.grow}>
          <Text style={styles.title}>{booking.booking_type.replace(/_/g, ' ').replace(/^./, letter => letter.toUpperCase())}</Text>
          <Text style={styles.copy}>{vehicle.registration} · {[customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email}</Text>
        </View>
      </View>
      <PrimaryButton label="Add to vehicle" onPress={() => onOpen({ vehicleId: vehicle.id, customerId: customer.user_id }, { bookingId: booking.id })} />
    </View>)}
    {!bookings.length ? <Text style={styles.copy}>No confirmed visits today. Search above to add to another vehicle.</Text> : null}
    <QuickRow title="Drafts" description="Resume a private upload" icon="file-tray-outline" onPress={onDrafts} />
  </View>;
}

function QuickRow({ title, description, icon, onPress }: { title: string; description?: string; icon: Icon; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
    <Ionicons color={colors.accent} name={icon} size={22} />
    <View style={styles.grow}><Text style={styles.title}>{title}</Text>{description ? <Text style={styles.copy}>{description}</Text> : null}</View>
    <Ionicons color={colors.muted} name="chevron-forward" size={18} />
  </Pressable>;
}

function Choices<T extends string>({ current, options, onChange }: {
  current: T; options: { key: T; label: string }[]; onChange: (value: T) => void;
}) {
  return <View style={styles.choices}>{options.map(option => <Pressable key={option.key} accessibilityRole="button"
    accessibilityState={{ selected: current === option.key }} style={[styles.chip, current === option.key && styles.chipSelected]} onPress={() => onChange(option.key)}>
    <Text style={[styles.chipText, current === option.key && styles.chipTextSelected]}>{option.label}</Text>
  </Pressable>)}</View>;
}

const views: { key: QuickView; label: string }[] = [
  { key: 'recent', label: 'Recent' }, { key: 'drafts', label: 'Drafts' }, { key: 'attention', label: 'Needs attention' },
];
const filters: { key: QuickFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'media', label: 'Photos' }, { key: 'documents', label: 'Documents' }, { key: 'notes', label: 'Notes' },
];

function inFilter(record: VaultRecord, filter: QuickFilter) {
  if (filter === 'all') return true;
  if (filter === 'media') return record.kind === 'media';
  if (filter === 'documents') return ['document', 'modification', 'invoice', 'dyno'].includes(record.kind);
  return record.kind === 'service' || record.kind === 'recommendation';
}

function exampleVisit(snapshot: StaffPortalSnapshot, target?: QuickVehicle): QuickVisit[] {
  const vehicle = target ? snapshot.vehicles.find(item => item.id === target.vehicleId && item.customer_id === target.customerId) : snapshot.vehicles[0];
  if (!vehicle) return [];
  const date = australianDateToIso(todayAustralianDate())!;
  const job: WorkshopJob = {
    id: 'sample-visit', customer_id: vehicle.customer_id, vehicle_id: vehicle.id, reference: 'PSI-DEMO-01',
    job_date: date, title: 'Major service', booking_request_id: null, created_at: date, created_by: null,
  };
  const base = { customer_id: job.customer_id, vehicle_id: job.vehicle_id, job_id: job.id, occurred_on: date,
    power_kw: null, torque_nm: null, run_stage: null, amount_cents: null, currency: 'AUD', source: 'staff',
    source_reference: null, published_at: date, created_at: date, created_by: null };
  return [{ key: job.id, job, records: [
    { ...base, id: 'sample-photos', kind: 'media', title: 'Workshop photos', notes: '' },
    { ...base, id: 'sample-pdf', kind: 'document', title: 'Inspection.pdf', notes: '' },
    { ...base, id: 'sample-note', kind: 'service', title: 'Customer note', notes: 'Front brakes inspected during the service.' },
  ] }];
}

export function StaffQuickRecords({ snapshot, target, initialView = 'recent', initialJobId, previewMode, onVehicle, onUpload, onDraft, onFullHistory }: {
  snapshot: StaffPortalSnapshot; target?: QuickVehicle; initialView?: QuickView; initialJobId?: string;
  previewMode: boolean; onVehicle: OpenVehicle; onUpload: OpenVehicle;
  onDraft: (draft: QuickDraft) => void; onFullHistory: OpenVehicle;
}) {
  const [view, setView] = useState<QuickView>(initialView);
  const [filter, setFilter] = useState<QuickFilter>('all');
  const [visits, setVisits] = useState<QuickVisit[]>(() => previewMode ? exampleVisit(snapshot, target) : []);
  const [drafts, setDrafts] = useState<QuickDraft[]>([]);
  const [expanded, setExpanded] = useState(initialJobId ?? (previewMode ? 'sample-visit' : ''));
  const [filesFor, setFilesFor] = useState<{ record: string; files: VaultAsset[] } | null>(null);
  const [loading, setLoading] = useState(!previewMode);
  const [fileBusy, setFileBusy] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [error, setError] = useState('');
  const [issue, setIssue] = useState('');
  const [revision, setRevision] = useState(0);
  const [limit, setLimit] = useState(8);
  const customerId = target?.customerId;
  const vehicleId = target?.vehicleId;

  useEffect(() => {
    if (previewMode) return;
    let current = true;
    const identity = customerId && vehicleId ? { customerId, vehicleId } : undefined;
    const getRows = async () => {
      if (view === 'recent') {
        const result = await loadQuickVisits(identity);
        if (current) {
          setVisits(result);
          setExpanded(currentKey => currentKey || result[0]?.key || '');
        }
      } else {
        const result = await loadQuickDrafts(identity);
        if (current) setDrafts(result);
      }
    };
    void getRows().then(() => { if (current) setError(''); })
      .catch(() => { if (current) setError('Records could not be loaded. Check your connection and retry.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [customerId, vehicleId, previewMode, revision, snapshot, view]);

  useEffect(() => {
    if (!imageUrl) return;
    const timer = setTimeout(() => setImageUrl(''), 60000);
    return () => clearTimeout(timer);
  }, [imageUrl]);

  const changeView = (next: QuickView) => {
    if (next === view) return;
    setError(''); setLoading(!previewMode);
    setView(next); setLimit(8); setExpanded(''); setFilesFor(null); setIssue('');
  };
  const recordFiles = async (record: VaultRecord) => {
    setIssue('');
    if (filesFor?.record === record.id) { setFilesFor(null); return; }
    if (fileBusy) return;
    if (previewMode || record.kind === 'service' || record.kind === 'recommendation') {
      setFilesFor({ record: record.id, files: [] });
      return;
    }
    setFileBusy(record.id);
    try {
      setFilesFor({ record: record.id, files: await loadQuickRecordFiles(record) });
    } catch {
      setIssue('The attached files could not be loaded. Try again.');
    } finally { setFileBusy(''); }
  };
  const openAsset = async (asset: VaultAsset) => {
    if (fileBusy || previewMode) return;
    setFileBusy(asset.id);
    setIssue('');
    try {
      const { data, error: problem } = await getSupabaseClient().functions.invoke('open-vault-file', {
        body: asset.id.startsWith('legacy:') ? { legacyFileId: asset.id.slice(7) } : { assetId: asset.id },
      });
      if (problem || !data?.url) throw new Error();
      if (asset.mime_type === 'application/pdf') await Linking.openURL(data.url);
      else setImageUrl(data.url);
    } catch {
      setIssue('This file could not be opened. Check your staff session and try again.');
    } finally { setFileBusy(''); }
  };
  const visibleVisits = visits.filter(visit => visit.records.some(row => inFilter(row, filter)));
  const visibleDrafts = drafts.filter(draft => (view === 'attention') === quickDraftNeedsAttention(draft));
  const count = view === 'recent' ? visibleVisits.length : visibleDrafts.length;
  const vehicle = target && [...snapshot.vehicles, ...snapshot.archivedVehicles].find(item => item.id === target.vehicleId && item.customer_id === target.customerId);
  return <View style={styles.stack}>
    <StaffVehicleFinder snapshot={snapshot} previewMode={previewMode} onOpen={onVehicle} />
    {target && vehicle ? <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>{vehicle.registration} · {vehicle.make} {vehicle.model}</Text>
      {!vehicle.archived_at ? <PrimaryButton label="Add to vehicle" onPress={() => onUpload(target)} /> : null}
      <PrimaryButton label="Full vehicle history & customer notes" variant="outline" onPress={() => onFullHistory(target)} />
    </View> : null}
    <Choices options={views} current={view} onChange={changeView} />
    {view === 'recent' ? <Choices options={filters} current={filter} onChange={value => { setFilter(value); setLimit(8); setFilesFor(null); }} /> : null}
    {loading ? <ActivityIndicator accessibilityLabel="Loading records" color={colors.accent} /> : null}
    {error ? <>
      <Text accessibilityRole="alert" style={styles.problem}>{error}</Text>
      <PrimaryButton label="Retry records" variant="outline" onPress={() => { setError(''); setLoading(true); setRevision(value => value + 1); }} />
    </> : null}
    {!loading && !error && view === 'recent' ? visibleVisits.slice(0, limit).map(visit => {
      const first = visit.records[0];
      const identity = { customerId: first.customer_id, vehicleId: first.vehicle_id };
      const recordVehicle = [...snapshot.vehicles, ...snapshot.archivedVehicles].find(item => item.id === first.vehicle_id && item.customer_id === first.customer_id);
      const open = expanded === visit.key;
      return <View key={visit.key} style={styles.card}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.plate}
          onPress={() => { setExpanded(open ? '' : visit.key); setFilesFor(null); setIssue(''); }}>
          <Ionicons name="build-outline" size={23} color={colors.accent} />
          <View style={styles.grow}>
            <Text style={styles.title}>{visit.job?.title || first.title}</Text>
            <Text style={styles.copy}>{[shortDate(visit.job?.job_date || first.occurred_on), recordVehicle?.registration].filter(Boolean).join(' · ')}</Text>
          </View>
          <Text style={first.source === 'customer_entry' ? styles.copy : styles.published}>{first.source === 'customer_entry' ? 'Customer entry' : 'Published'}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
        </Pressable>
        {open ? <>
          {visit.records.filter(record => inFilter(record, filter)).map(record => <View key={record.id} style={styles.stack}>
            <QuickRow title={record.title} description={record.source === 'customer_entry' ? 'Customer supplied · Unverified' : undefined}
              icon={record.kind === 'media' ? 'images-outline' : record.kind === 'service' || record.kind === 'recommendation' ? 'chatbox-outline' : 'document-outline'}
              onPress={() => void recordFiles(record)} />
            {fileBusy === record.id ? <ActivityIndicator accessibilityLabel="Loading attached files" color={colors.accent} /> : null}
            {filesFor?.record === record.id ? <>
              {record.notes.trim() ? <Text selectable style={styles.copy}>{record.notes}</Text> : null}
              <View style={styles.assetRows}>{filesFor.files.map(file => file.mime_type.startsWith('image/')
                ? <PrivateVaultThumbnail compact key={file.id} asset={file} onOpen={() => void openAsset(file)} />
                : <PrimaryButton key={file.id} label={file.caption || 'Open PDF'} variant="outline" onPress={() => void openAsset(file)} />)}</View>
              {!record.notes.trim() && !filesFor.files.length ? <Text style={styles.copy}>{previewMode ? 'Sample attachment' : 'This record has no attachment.'}</Text> : null}
            </> : null}
          </View>)}
          {visit.job && recordVehicle && !recordVehicle.archived_at ? <PrimaryButton label="Add to this visit" variant="outline" onPress={() => onUpload(identity, { jobId: visit.job!.id })} /> : null}
        </> : null}
      </View>;
    }) : null}
    {!loading && !error && view !== 'recent' ? visibleDrafts.slice(0, limit).map(draft => {
      const car = snapshot.vehicles.find(item => item.id === draft.job.vehicle_id && item.customer_id === draft.job.customer_id);
      return <QuickRow key={draft.id} title={draft.job.title} icon={view === 'attention' ? 'alert-circle-outline' : 'file-tray-outline'}
        description={[car?.registration, view === 'attention' ? 'Unfinished files' : 'Private draft ready for review', shortDate(draft.job.job_date)].filter(Boolean).join(' · ')}
        onPress={() => onDraft(draft)} />;
    }) : null}
    {!loading && !error && !count ? <Text style={styles.copy}>{view === 'recent' ? 'No records match this view.' : view === 'drafts' ? 'No ready drafts.' : 'No unfinished uploads need attention.'}</Text> : null}
    {!loading && !error && count > limit ? <PrimaryButton label="Show more" variant="outline" onPress={() => setLimit(value => value + 8)} /> : null}
    {issue ? <Text accessibilityRole="alert" style={styles.problem}>{issue}</Text> : null}
    <StaffModal visible={Boolean(imageUrl)} onRequestClose={() => setImageUrl('')}>
      <View style={styles.viewer}>
        <PrimaryButton label="Close photo" onPress={() => setImageUrl('')} />
        <ScrollView contentContainerStyle={styles.photoArea}>{imageUrl ? <Image accessibilityLabel="Workshop photo" resizeMode="contain" source={{ uri: imageUrl }} style={styles.photo} /> : null}</ScrollView>
      </View>
    </StaffModal>
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  search: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, gap: 8 },
  input: { borderWidth: 0, backgroundColor: 'transparent', flex: 1, paddingHorizontal: 0 },
  heading: { color: colors.white, fontWeight: '900', fontSize: 22, marginTop: 4 },
  card: { borderRadius: 14, borderColor: colors.line, borderWidth: 1, padding: 12, backgroundColor: colors.panel, gap: 10 },
  plate: { flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 45 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 52, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 11, backgroundColor: colors.panel },
  pressed: { opacity: 0.75 },
  title: { color: colors.white, fontWeight: '800', fontSize: 16 },
  copy: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  problem: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  published: { color: colors.success, fontSize: 12, fontWeight: '800' },
  grow: { flex: 1, minWidth: 0 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12 },
  chipSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { color: colors.white, fontWeight: '800', fontSize: 13 },
  chipTextSelected: { color: colors.ink },
  assetRows: { gap: 8 },
  viewer: { flex: 1, padding: 18, backgroundColor: colors.ink },
  photoArea: { flexGrow: 1 },
  photo: { flex: 1, minHeight: 360, width: '100%' },
});
