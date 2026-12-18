import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { StaffScrollSelect } from '@/components/staff-scroll-select';
import { Field, FormInput, PrimaryButton } from '@/components/ui';
import { colors } from '@/constants/brand';
import { australianDateToIso, formatAustralianDateTime, todayAustralianDate } from '@/lib/australian-date';
import type { CustomerProfileRow, CustomerVehicleRow } from '@/lib/database.types';
import type { WorkshopJob } from '@/lib/performance-plus';
import {
  loadQuickJobs, MAX_QUICK_FILES, openQuickDraft, publishQuickUpload, quickDraftCounts,
  quickDraftNeedsAttention, saveQuickUpload, type QuickDraft, type QuickFiles,
} from '@/lib/staff-quick-upload';
import { createOrFindWorkshopJob } from '@/lib/staff-vault';

type QuickUploadProps = {
  customer: CustomerProfileRow;
  vehicle: CustomerVehicleRow;
  bookingId?: string;
  jobId?: string;
  draftId?: string;
  previewMode: boolean;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
  onViewRecords: (id: string | undefined, view: 'recent' | 'drafts' | 'attention') => void;
};

type InputAction = 'camera' | 'library' | 'pdf' | 'note';
const emptyFiles = (): QuickFiles => ({ media: [], document: [] });
const todayIso = () => australianDateToIso(todayAustralianDate())!;

export function StaffQuickUpload({
  customer, vehicle, bookingId, jobId, draftId, previewMode, onBusyChange, onDirtyChange, onViewRecords,
}: QuickUploadProps) {
  const target = { customerId: customer.user_id, vehicleId: vehicle.id };
  const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email;
  const [batchId] = useState(() => draftId || Crypto.randomUUID());
  const [jobs, setJobs] = useState<WorkshopJob[]>(() => previewMode ? [{
    id: 'sample-visit', customer_id: customer.user_id, vehicle_id: vehicle.id,
    booking_request_id: bookingId || null, reference: 'PSI-DEMO-01',
    title: 'Major service', job_date: todayIso(), created_at: '', created_by: null,
  }] : []);
  const [jobChoice, setJobChoice] = useState(previewMode ? 'sample-visit' : '');
  const [newVisitTitle, setNewVisitTitle] = useState('');
  const [saved, setSaved] = useState<QuickDraft | null>(null);
  const [files, setFiles] = useState<QuickFiles>(emptyFiles);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [review, setReview] = useState(false);
  const [loading, setLoading] = useState(!previewMode);
  const [loadVersion, setLoadVersion] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const inProgress = useRef(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [published, setPublished] = useState(false);

  useEffect(() => {
    if (previewMode) return;
    let active = true;
    const load = async () => {
      const available = await loadQuickJobs({ customerId: customer.user_id, vehicleId: vehicle.id }, { bookingId, jobId });
      if (!active) return;
      setJobs(available);
      if (available.length === 1 && (bookingId || jobId || available[0].booking_request_id)) setJobChoice(available[0].id);
      if ((jobId || bookingId) && available.length !== 1) throw new Error('The verified visit is unavailable. Return to the booking and refresh it.');
      if (!draftId) return;
      const loaded = await openQuickDraft(draftId, available[0]);
      if (!active) return;
      setSaved(loaded);
      setNote(loaded.records.find(record => record.kind === 'service')?.notes ?? '');
      setPublished(loaded.records.every(record => record.published_at));
    };
    void load().catch(issue => { if (active) setLoadError(uploadError(issue, 'The visit could not be loaded.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [bookingId, customer.user_id, draftId, jobId, loadVersion, previewMode, vehicle.id]);

  useEffect(() => {
    const savedNote = saved?.records.find(record => record.kind === 'service')?.notes ?? '';
    onDirtyChange(!previewMode && !published && Boolean(files.media.length || files.document.length || note.trim() !== savedNote || (!saved && newVisitTitle.trim())));
    return () => onDirtyChange(false);
  }, [files, newVisitTitle, note, onDirtyChange, previewMode, published, saved]);
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false); }, [busy, onBusyChange]);

  const job = jobs.find(item => item.id === jobChoice);
  const visitReady = Boolean(job || (jobChoice === 'new' && newVisitTitle.trim()));
  const hasEntries = Boolean(saved || note.trim() || files.media.length || files.document.length);
  const media = saved ? quickDraftCounts(saved, 'media') : null;
  const documents = saved ? quickDraftCounts(saved, 'document') : null;
  const noteSaved = saved?.records.some(record => record.kind === 'service') ?? false;

  const add = async (action: InputAction) => {
    if (inProgress.current || !visitReady) return;
    setError('');
    setMessage('');
    setReview(false);
    if (action === 'note') { setNoteOpen(true); return; }
    const type = action === 'pdf' ? 'document' : 'media';
    const counts = type === 'document' ? documents : media;
    const remaining = (counts ? counts.expected - counts.ready : MAX_QUICK_FILES) - files[type].length;
    if (remaining <= 0) { setError('Remove a selected file before adding another.'); return; }
    inProgress.current = true;
    setBusy(true);
    try {
      let picked: DocumentPicker.DocumentPickerAsset[];
      if (previewMode) {
        picked = [{
          uri: 'preview:' + action + ':' + String(files[type].length),
          name: type === 'document' ? 'Inspection.pdf' : 'Workshop photo ' + String(files[type].length + 1) + '.jpg',
          mimeType: type === 'document' ? 'application/pdf' : 'image/jpeg', lastModified: 0,
        }];
      } else if (action === 'pdf') {
        const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', multiple: true, copyToCacheDirectory: true });
        if (result.canceled) return;
        picked = result.assets.map(file => ({ ...file, mimeType: file.mimeType || 'application/pdf' }));
      } else {
        if (action === 'camera') {
          const permission = await ImagePicker.requestCameraPermissionsAsync();
          if (!permission.granted) throw new Error('Allow camera access in your phone settings, or use Photo library.');
        }
        const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: false, quality: 1, base64: false, exif: false };
        const result = action === 'camera'
          ? await ImagePicker.launchCameraAsync(options)
          : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: remaining });
        if (result.canceled) return;
        picked = result.assets.map((asset, index) => ({
          uri: asset.uri, name: asset.fileName ?? 'Workshop photo ' + (files.media.length + index + 1) + '.jpg',
          mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize, lastModified: Date.now(),
        }));
      }
      const collection = new Map([...files[type], ...picked].map(file => [file.uri, file]));
      const combined = [...collection.values()];
      if (combined.length > files[type].length + remaining) {
        setError('Choose up to ' + remaining + ' more files, or remove a selection first.');
        return;
      }
      setFiles(previous => ({ ...previous, [type]: combined }));
    } catch (issue) {
      setError(uploadError(issue, 'The picker could not open. Try again.'));
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  };

  const submit = async (publish: boolean) => {
    if (inProgress.current || !visitReady || !hasEntries || (publish && !review)) return;
    if (previewMode) { setMessage('Sample review only. The signed-in portal saves private drafts and publishes after confirmation.'); return; }
    inProgress.current = true;
    setBusy(true);
    setError('');
    setMessage(publish ? 'Preparing records…' : 'Saving private draft…');
    let destination = job;
    try {
      if (!destination) {
        destination = await createOrFindWorkshopJob({
          ...target, reference: 'PSI-PORTAL-' + batchId.toUpperCase(), title: newVisitTitle.trim(), date: todayIso(),
        });
        const created = destination;
        setJobs(previous => previous.some(item => item.id === created.id) ? previous : [created, ...previous]);
        setJobChoice(created.id);
        setNewVisitTitle('');
      }
      const draft = await saveQuickUpload({ id: batchId, job: destination, files, note }, setMessage);
      setSaved(draft);
      setFiles(emptyFiles());
      if (quickDraftNeedsAttention(draft)) {
        setError('Some files are unfinished. Choose the remaining original files and try again.');
        setMessage('Your completed files are saved privately in Drafts.');
      } else if (publish) {
        await publishQuickUpload(draft);
        setPublished(true);
        setMessage('Published to ' + vehicle.registration + '. Find it under Records.');
      } else {
        setMessage('Private draft saved. Reopen it from Records when ready.');
      }
      setReview(false);
    } catch (issue) {
      if (destination) {
        const draft = await openQuickDraft(batchId, destination).catch(() => null);
        if (draft) {
          setSaved(draft);
          if (draft.records.every(record => record.published_at)) {
            setPublished(true);
            setFiles(emptyFiles());
            setMessage('Published to ' + vehicle.registration + '. Find it under Records.');
            return;
          }
        }
      }
      setMessage('');
      setError(uploadError(issue, 'The upload could not finish. Retry the same files or reopen the private draft in Records.'));
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  };

  const uploadActions: { action: InputAction; label: string; icon: keyof typeof Ionicons.glyphMap; available: boolean }[] = [
    { action: 'camera', label: 'Take photo', icon: 'camera-outline', available: !media || media.ready < media.expected },
    { action: 'library', label: 'Photo library', icon: 'images-outline', available: !media || media.ready < media.expected },
    { action: 'pdf', label: 'Add PDF', icon: 'document-attach-outline', available: !documents || documents.ready < documents.expected },
    { action: 'note', label: noteSaved ? 'Edit note' : 'Write note', icon: 'create-outline', available: !saved || noteSaved },
  ];
  const visibleFiles = showFiles ? [...files.media, ...files.document] : files.document.slice(0, 2);

  return <View style={styles.stack}>
    <View style={styles.identity}>
      <Ionicons name="car-sport-outline" size={34} color={colors.accent} />
      <View style={styles.grow}>
        <Text style={styles.rego}>{vehicle.registration || 'No registration saved'}</Text>
        <Text style={styles.title}>{vehicle.year} {vehicle.make} {vehicle.model}</Text>
        <Text style={styles.copy}>{name}</Text>
        {job ? <Text style={styles.copy}>{job.title} · {shortDate(job.job_date)}</Text> : null}
      </View>
    </View>
    {loading ? <ActivityIndicator accessibilityLabel="Loading workshop visit" color={colors.accent} /> : null}
    {loadError ? <>
      <Text accessibilityRole="alert" style={styles.problem}>{loadError}</Text>
      <PrimaryButton label="Reload visit" variant="outline" onPress={() => { setLoadError(''); setLoading(true); setLoadVersion(value => value + 1); }} />
    </> : null}
    {!loading && !loadError && !saved && !bookingId && !jobId && !published ? <>
      <StaffScrollSelect label="Workshop visit" value={jobChoice} disabled={busy || review || Boolean(files.media.length || files.document.length || note.trim())}
        placeholder="Choose the matching visit" searchable options={[
          ...jobs.map(item => ({ value: item.id, label: item.title, sublabel: shortDate(item.job_date) + ' · ' + item.reference })),
          { value: 'new', label: 'Start a new workshop visit', sublabel: 'For work without an existing visit' },
        ]} onChange={value => { setJobChoice(value); setReview(false); }} />
      {jobChoice === 'new' ? <Field label="Visit name">
        <FormInput value={newVisitTitle} editable={!busy && !review} onChangeText={setNewVisitTitle} maxLength={120} placeholder="e.g. Brake inspection" />
      </Field> : null}
    </> : null}
    {!loading && !loadError && !published ? <>
      {!review ? <View style={styles.actions}>
        {uploadActions.map(({ action, label, icon, available }) => <Pressable key={action} accessibilityRole="button"
          accessibilityState={{ disabled: busy || !visitReady || !available }} disabled={busy || !visitReady || !available}
          style={[styles.action, (!visitReady || !available || busy) && styles.disabled]}
          accessibilityLabel={label} onPress={() => void add(action)}>
          <Ionicons color={colors.accent} size={24} name={icon} />
          <Text style={styles.actionText}>{label}</Text>
        </Pressable>)}
      </View> : null}
      {noteOpen && (!saved || noteSaved) && !review ? <Field label="Note for the customer">
        <FormInput autoFocus multiline editable={!busy} value={note} onChangeText={setNote} maxLength={4000} style={styles.note}
          placeholder="Add the workshop update here" textAlignVertical="top" />
      </Field> : null}
      {hasEntries ? <View style={styles.queue}>
        <Text style={styles.title}>{review ? 'Check these records' : saved ? 'Private draft' : 'Ready to publish'}</Text>
        {saved && (media?.expected || documents?.expected) ? <Text style={styles.copy}>
          {[media?.expected ? media.ready + ' of ' + media.expected + ' photos ready' : '', documents?.expected ? documents.ready + ' of ' + documents.expected + ' PDFs ready' : ''].filter(Boolean).join(' · ')}
        </Text> : null}
        {files.media.length ? <View style={styles.thumbnails}>
          {files.media.slice(0, 3).map(file => <View key={file.uri} style={styles.thumbnail}>
            {previewMode ? <Ionicons name="image-outline" size={28} color={colors.accent} /> : <Image accessibilityLabel={file.name} source={{ uri: file.uri }} style={styles.photo} />}
          </View>)}
        </View> : null}
        {files.media.length ? <Text style={styles.copy}>{files.media.length} {files.media.length === 1 ? 'photo' : 'photos'} selected</Text> : null}
        {visibleFiles.map(file => <View style={styles.file} key={file.uri}>
          <Ionicons name={files.document.includes(file) ? 'document-outline' : 'image-outline'} size={19} color={colors.accent} />
          <Text numberOfLines={1} style={[styles.copy, styles.grow]}>{file.name}</Text>
          {!busy && !review ? <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + file.name} hitSlop={8} onPress={() => {
            setFiles(current => ({ media: current.media.filter(item => item.uri !== file.uri), document: current.document.filter(item => item.uri !== file.uri) }));
          }}><Ionicons name="close-circle-outline" size={22} color={colors.muted} /></Pressable> : null}
        </View>)}
        {files.media.length || files.document.length > 2 ? <PrimaryButton label={showFiles ? 'Hide file list' : 'See selected files'} variant="outline" onPress={() => setShowFiles(value => !value)} /> : null}
        {saved?.assets.filter(asset => asset.ready && asset.mime_type === 'application/pdf').map(asset => <Text key={asset.id} style={styles.copy}>{asset.caption || 'Saved PDF'}</Text>)}
        {(note.trim() || noteSaved) ? <Text style={styles.copy}>{review ? note : '1 note for the customer'}</Text> : null}
        {review ? <Text style={styles.copy}>Check the rego and visit above. Photos, PDFs and the note are added to this vehicle. The customer sees records covered by their existing app access.</Text> : null}
      </View> : null}
      <View style={styles.footer}>
        <View style={styles.footerButton}><PrimaryButton label={review ? 'Back to files' : 'Save draft'} variant="outline"
          disabled={busy || !visitReady || !hasEntries} onPress={() => review ? setReview(false) : void submit(false)} /></View>
        <View style={styles.footerButton}><PrimaryButton label={review ? 'Confirm & publish' : 'Review & publish'}
          disabled={busy || !visitReady || !hasEntries} onPress={() => review ? void submit(true) : setReview(true)} /></View>
      </View>
    </> : null}
    {message ? <Text accessibilityLiveRegion="polite" style={styles.copy}>{message}</Text> : null}
    {error ? <Text accessibilityRole="alert" style={styles.problem}>{error}</Text> : null}
    <PrimaryButton label={published ? 'View in Records' : saved ? 'Open Workshop records' : 'View vehicle records'} variant="outline" disabled={busy}
      onPress={() => onViewRecords(job?.id, published || !saved ? 'recent' : quickDraftNeedsAttention(saved) ? 'attention' : 'drafts')} />
  </View>;
}

export function shortDate(date: string) {
  if (!date) return '';
  const value = formatAustralianDateTime(date.length === 10 ? date + 'T12:00:00+10:00' : date);
  return value.split(',')[0] || date;
}

function uploadError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

const styles = StyleSheet.create({
  stack: { gap: 13 },
  identity: { alignItems: 'center', flexDirection: 'row', gap: 14, borderWidth: 1, borderColor: colors.line, borderRadius: 15, backgroundColor: colors.panel, padding: 16 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { flexBasis: '47%', flexGrow: 1, minHeight: 76, backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 14, gap: 6, alignItems: 'center', justifyContent: 'center', padding: 8 },
  actionText: { color: colors.white, textAlign: 'center', fontSize: 15, fontWeight: '800' },
  disabled: { opacity: 0.48 },
  rego: { color: colors.accent, fontWeight: '900', fontSize: 22 },
  title: { color: colors.white, fontWeight: '800', fontSize: 17 },
  copy: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  problem: { color: colors.danger, fontSize: 14, lineHeight: 20 },
  grow: { flex: 1 },
  queue: { padding: 13, borderRadius: 14, borderColor: colors.line, borderWidth: 1, backgroundColor: colors.panel, gap: 9 },
  thumbnails: { flexDirection: 'row', gap: 8 },
  thumbnail: { flex: 1, maxWidth: 150, aspectRatio: 1.25, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  photo: { width: '100%', height: '100%' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 3 },
  note: { minHeight: 86 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  footerButton: { flexGrow: 1, flexBasis: 133 },
});
