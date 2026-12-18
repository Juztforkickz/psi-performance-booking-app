import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Field, FormInput, PrimaryButton } from '@/components/ui';
import { CalendarDateField } from '@/components/calendar-date-field';
import { StaffScrollSelect } from '@/components/staff-scroll-select';
import { StaffXeroDirectory, type XeroDirectoryContact } from '@/components/staff-xero-directory';
import { StaffModal } from '@/components/staff-modal';
import { colors, spacing } from '@/constants/brand';
import { australianDateToIso, todayAustralianDate } from '@/lib/australian-date';
import type { StaffPortalSnapshot } from '@/lib/staff-portal';
import { createOrFindWorkshopJob, publishVaultRecord } from '@/lib/staff-vault';
import { publishVehiclePhotos } from '@/lib/staff-photo-upload';
import { xeroImportFailureMessage } from '@/lib/xero-import-feedback';
import { xeroWorkshopJobReference } from '@/lib/xero-workshop-reference';
import { aud, PUBLISHABLE_VAULT_KINDS, VAULT_LABELS, vaultClient, type VaultKind } from '@/lib/performance-plus';
import { getSupabaseClient, SUPABASE_CONNECTION } from '@/lib/supabase';
import { useStaffDiscardConfirmation } from '@/hooks/use-staff-discard-confirmation';

type ChangeCallbacks = { onDirtyChange?: (dirty: boolean) => void; onBusyChange?: (busy: boolean) => void };

export function StaffVaultPublisher({ snapshot, fixedKind, initialCustomerId, initialVehicleId, onDirtyChange, onBusyChange, fixedIdentity = false, compact = false, previewMode = false }: {
  snapshot: StaffPortalSnapshot;
  fixedKind?: VaultKind;
  initialCustomerId?: string;
  initialVehicleId?: string;
  fixedIdentity?: boolean;
  compact?: boolean;
  previewMode?: boolean;
} & ChangeCallbacks) {
  const [customerId, setCustomerId] = useState(() => snapshot.customers.some(c => c.user_id === initialCustomerId) ? initialCustomerId! : '');
  const [vehicleId, setVehicleId] = useState(() => snapshot.vehicles.some(v => v.id === initialVehicleId && v.customer_id === customerId) ? initialVehicleId! : '');
  const [reference, setReference] = useState('');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [initialDate] = useState(todayAustralianDate);
  const [date, setDate] = useState(initialDate);
  const [kind, setKind] = useState<VaultKind>(fixedKind ?? 'media');
  const [phase, setPhase] = useState<'before' | 'progress' | 'after'>('before');
  const [files, setFiles] = useState<DocumentPicker.DocumentPickerAsset[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [power, setPower] = useState('');
  const [torque, setTorque] = useState('');
  const [odometer, setOdometer] = useState('');
  const [odometerDate, setOdometerDate] = useState('');
  const vehicles = snapshot.vehicles.filter(v => v.customer_id === customerId);
  const selectedCustomer = snapshot.customers.find(c => c.user_id === customerId);
  const selectedVehicle = vehicles.find(v => v.id === vehicleId);
  const dirty = Boolean(reference || title || notes || power || torque || odometer || odometerDate || files.length || confirmed || date !== initialDate || (kind === 'dyno' && phase !== 'before'));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const validatedJob = async () => {
    if (previewMode) throw new Error('Preview only. Workshop jobs cannot be created.');
    const iso = australianDateToIso(date);
    if (!iso || !confirmed || !selectedCustomer || !selectedVehicle || !title.trim()) {
      throw new Error('Choose the customer and vehicle, enter a title and valid date, then confirm the match.');
    }
    return { iso, job: await createOrFindWorkshopJob({ customerId, vehicleId, reference, title, date: iso }) };
  };

  const downloadManifest = async () => {
    if (previewMode || Platform.OS !== 'web' || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const { job } = await validatedJob();
      const blob = new Blob([JSON.stringify({ schema: 1, project_ref: SUPABASE_CONNECTION.projectRef, job_id: job.id, customer_id: customerId, vehicle_id: vehicleId, registration: selectedVehicle!.registration, reference: job.reference, job_date: job.job_date }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'psi-job.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage('Save psi-job.json in this job’s workshop folder. The uploader checks it against the saved vehicle.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The folder file could not be created.');
    } finally { setBusy(false); }
  };

  const selectPhotos = async () => {
    if (previewMode || busy) return;
    setBusy(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: true, selectionLimit: 50, quality: 1, base64: false, exif: false });
      if (result.canceled) return;
      if (!result.assets.length || result.assets.some(asset => !asset.uri)) throw new Error('PHOTO_UNAVAILABLE');
      setFiles(result.assets.map((asset, index) => ({ uri: asset.uri, name: asset.fileName ?? `Photo ${index + 1}.jpg`, mimeType: asset.mimeType ?? 'image/jpeg', size: asset.fileSize, lastModified: Date.now() })));
      setConfirmed(false); setMessage('');
    } catch { setMessage('Photos could not be selected. Please try again.'); }
    finally { setBusy(false); }
  };

  const selectFiles = async () => {
    if (previewMode || busy) return;
    setBusy(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: kind === 'dyno' || kind === 'invoice' ? 'application/pdf' : ['image/*', 'application/pdf'], multiple: true, copyToCacheDirectory: true });
      if (!result.canceled) { setFiles(result.assets); setConfirmed(false); setMessage(''); }
    } catch { setMessage('Files could not be selected. Please try again.'); }
    finally { setBusy(false); }
  };

  const publish = async () => {
    if (previewMode || busy || !confirmed) return;
    setBusy(true);
    setMessage('');
    try {
      if (kind === 'media') {
        if (!selectedCustomer || !selectedVehicle) throw new Error('Choose the customer and vehicle.');
        const result = await publishVehiclePhotos({ customerId, vehicleId, date: australianDateToIso(initialDate)!, files, notes }, setMessage);
        setFiles(result.failed);
        setConfirmed(result.failed.length > 0);
        if (!result.failed.length) { setNotes(''); onDirtyChange?.(false); }
        setMessage(`${result.uploaded} uploaded. ${result.skipped} duplicates skipped.${result.failed.length ? ` ${result.failed.length} not uploaded. ${result.errors[0]} Press Publish to retry only these files. Completed photos are already saved.` : ' Saved photos are in this vehicle’s profile.'}`);
        return;
      }
      if ((power && (!Number.isFinite(Number(power)) || !(Number(power) > 0))) || (torque && (!Number.isFinite(Number(torque)) || !(Number(torque) > 0)))) throw new Error('Power and torque must be positive numbers.');
      const { iso, job } = await validatedJob();
      await publishVaultRecord(job, { kind, title, notes, date: iso, odometerKm: odometer, odometerDate: odometerDate || date, files, phase: kind === 'dyno' ? phase : null, powerKw: power ? Number(power) / 1.34102209 : undefined, torqueNm: torque ? Number(torque) : undefined, runStage: kind === 'dyno' ? phase === 'progress' ? 'baseline' : phase : undefined }, setMessage);
      setReference(''); setTitle(''); setNotes(''); setPower(''); setTorque(''); setOdometer(''); setOdometerDate('');
      setFiles([]); setConfirmed(false); setDate(initialDate); setPhase('before');
      onDirtyChange?.(false);
      setMessage('Published to this vehicle’s Performance+ vault.');
    } catch (error) {
      setMessage(error instanceof Error
        ? error.message === 'ODOMETER_INVALID' ? 'Enter whole kilometres from 0 to 9999999, or leave the field blank.'
          : error.message === 'ODOMETER_DATE_INVALID' ? 'Choose the date the kilometres were recorded, today or earlier.' : error.message
        : 'Publication failed. Check your staff session and try again.');
    } finally { setBusy(false); }
  };

  if (fixedIdentity && (!selectedCustomer || !selectedVehicle || customerId !== initialCustomerId || vehicleId !== initialVehicleId)) {
    return <Text accessibilityRole="alert" style={styles.error}>Choose a valid customer and vehicle before adding this record.</Text>;
  }
  return (
    <View pointerEvents={busy ? 'none' : 'auto'} style={styles.stack}>
      {previewMode ? <Text style={styles.muted}>Preview only · Try entering job details. Uploads and publishing are unavailable.</Text> : null}
      {!fixedIdentity ? <><StaffScrollSelect label="Customer" value={customerId} options={customerOptions(snapshot)} searchable onChange={id => { if (busy) return; setCustomerId(id); setVehicleId(''); setOdometer(''); setOdometerDate(''); setFiles([]); setConfirmed(false); setMessage(''); }} />
      <StaffScrollSelect label="Vehicle" value={vehicleId} options={vehicles.map(v => ({ value: v.id, label: `${v.year} ${v.make} ${v.model}`, sublabel: v.registration }))} searchable onChange={id => { if (busy) return; setVehicleId(id); setOdometer(''); setOdometerDate(''); setFiles([]); setConfirmed(false); setMessage(''); }} /></> : null}
      <View style={styles.card}>
        {kind !== 'media' ? <><Field label="PSI job reference"><FormInput editable={!busy} value={reference} onChangeText={value => { setReference(value); setConfirmed(false); }} placeholder="PSI-2026-0123" /></Field>
        <Field label="Title"><FormInput editable={!busy} value={title} onChangeText={value => { setTitle(value); setConfirmed(false); }} placeholder="Major service" /></Field>
        <CalendarDateField disabled={busy} label="Job date" maximumDate={australianDateToIso(initialDate) ?? undefined} onChange={value => { setDate(value); setConfirmed(false); }} value={date} /></> : null}
        {!fixedKind ? <View style={styles.choices}>{PUBLISHABLE_VAULT_KINDS.map(value => <Choice disabled={busy} key={value} label={value === 'media' ? 'Photos' : VAULT_LABELS[value]} selected={kind === value} onPress={() => { setKind(value); setFiles([]); setConfirmed(false); }} />)}</View> : null}
        {kind === 'dyno' ? <View style={styles.choices}>{(['before', 'progress', 'after'] as const).map(value => <Choice disabled={busy} key={value} label={value === 'progress' ? 'Baseline' : `${value[0].toUpperCase()}${value.slice(1)}`} selected={phase === value} onPress={() => { setPhase(value); setConfirmed(false); }} />)}</View> : null}
        {kind === 'dyno' ? <><Field label="Power · HP at hubs" hint="Optional"><FormInput editable={!busy} value={power} onChangeText={value => { setPower(value); setConfirmed(false); }} keyboardType="decimal-pad" /></Field><Field label="Torque · Nm at hubs" hint="Optional"><FormInput editable={!busy} value={torque} onChangeText={value => { setTorque(value); setConfirmed(false); }} keyboardType="decimal-pad" /></Field></> : null}
        {kind !== 'media' ? <>
          <Field label="Workshop odometer (km)" hint="Optional. Saved with its recorded date for you and the customer."><FormInput editable={!busy} keyboardType="number-pad" maxLength={7} value={odometer} onChangeText={value => { setOdometer(value); setConfirmed(false); }} /></Field>
          {odometer.trim() ? <CalendarDateField disabled={busy} label="Kilometres recorded on" maximumDate={australianDateToIso(initialDate) ?? undefined} value={odometerDate || date} onChange={value => { setOdometerDate(value); setConfirmed(false); }} /> : null}
        </> : null}
        <Field label="Notes" hint="Optional"><FormInput editable={!busy} value={notes} onChangeText={value => { setNotes(value); setConfirmed(false); }} multiline style={styles.notes} textAlignVertical="top" /></Field>
        {kind === 'media' ? <View style={styles.uploadActions}>
          <UploadAction label="Upload photos" hint="Choose photos from your photo library" icon="images-outline" primary disabled={previewMode || busy} onPress={() => void selectPhotos()} />
          <UploadAction label="Upload file" hint="Choose an image or PDF from Files" icon="document-outline" disabled={previewMode || busy} onPress={() => void selectFiles()} />
        </View> : <PrimaryButton disabled={previewMode || busy} label={kind === 'dyno' || kind === 'invoice' ? 'Choose PDFs' : 'Choose files'} variant="outline" onPress={() => void selectFiles()} />}
        <Text style={styles.muted}>{previewMode ? 'Preview only · File selection is unavailable.' : <>{files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} selected` : 'No files selected'}{compact ? '' : ' · Photos resized automatically; PDFs kept intact.'}</>}</Text>
        {files.length ? <PrimaryButton disabled={busy} label="Clear files" variant="outline" onPress={() => { setFiles([]); setConfirmed(false); }} /> : null}
      </View>
      <View style={styles.review}>
        {!compact ? <Text style={styles.title}>Check and publish</Text> : null}
        {!fixedIdentity ? selectedCustomer && selectedVehicle ? <Text style={styles.copy}>{displayName(selectedCustomer)}{'\n'}{selectedVehicle.year} {selectedVehicle.make} {selectedVehicle.model} · {selectedVehicle.registration}</Text> : <Text style={styles.muted}>Select the customer and vehicle above.</Text> : null}
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: confirmed }} disabled={busy} onPress={() => setConfirmed(value => !value)} style={styles.confirm}>
          <Ionicons color={colors.accent} name={confirmed ? 'checkbox' : 'square-outline'} size={25} />
          <Text style={styles.confirmText}>{kind === 'media' ? 'I checked the customer and registration. These photos and files belong to this vehicle.' : 'I checked the customer, registration and job. These records belong to this vehicle.'}</Text>
        </Pressable>
        <PrimaryButton disabled={previewMode || !confirmed || busy || !selectedVehicle || (kind === 'media' && !files.length)} label={previewMode ? 'Preview only · Publish' : 'Publish'} loading={busy} onPress={() => void publish()} />
        {Platform.OS === 'web' && kind !== 'media' ? <PrimaryButton disabled={previewMode || !confirmed || busy || !selectedVehicle} label="Download PC folder file" variant="outline" onPress={() => void downloadManifest()} /> : null}
        {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}
      </View>
    </View>
  );
}

type VaultImportReview = {
  id: string;
  reason: string;
  source: string;
  source_key: string;
  status: string;
  identifiers: Record<string, unknown>;
  attempt_count: number;
  last_error_code: string | null;
};

const VISIBLE_IMPORT_STATUSES = ['pending', 'processing', 'needs_review', 'waiting_for_customer', 'matched', 'failed', 'imported'] as const;
type ImportTab = 'review' | 'waiting' | 'imported';

function importTab(value: string): ImportTab {
  return value === 'waiting' || value === 'imported' ? value : 'review';
}

export function StaffVaultReview({ snapshot, owner, focusImportId = '', initialTab = '', previewMode = false, onApproveAndInvite, onRefresh, onDirtyChange, onBusyChange }: {
  snapshot: StaffPortalSnapshot;
  owner: boolean;
  focusImportId?: string;
  initialTab?: string;
  previewMode?: boolean;
  onApproveAndInvite?: (email: string, workshopContactId?: string) => void;
  onRefresh?: () => void;
} & ChangeCallbacks) {
  const [imports, setImports] = useState<VaultImportReview[]>(() => previewMode ? snapshot?.vaultImports ?? [] : []);
  const [drafts, setDrafts] = useState<{ id: string; title: string; created_at: string }[]>([]);
  const [busy, setBusy] = useState(!previewMode);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(previewMode);
  const [activeTab, setActiveTab] = useState<ImportTab>(() => importTab(initialTab));
  const [selectedId, setSelectedId] = useState('');
  const [openedFocusId, setOpenedFocusId] = useState('');
  const [editing, setEditing] = useState(false);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [draftId, setDraftId] = useState('');
  const { confirmDiscard, discardDialog } = useStaffDiscardConfirmation();
  const waitingImports = imports.filter(item => item.status === 'waiting_for_customer');
  const importedItems = imports.filter(item => item.status === 'imported');
  const reviewImports = imports.filter(item => item.status !== 'waiting_for_customer' && item.status !== 'imported');
  const visibleImports = activeTab === 'waiting' ? waitingImports : activeTab === 'imported' ? importedItems : reviewImports;
  const selected = imports.find(item => item.id === selectedId);
  const closeInvoice = () => {
    if (working || busy) return;
    const close = () => { setSelectedId(''); setEditing(false); };
    if (editing) confirmDiscard(close); else close();
  };
  useEffect(() => { onDirtyChange?.(editing); }, [editing, onDirtyChange]);
  useEffect(() => { onBusyChange?.(busy || working); }, [busy, working, onBusyChange]);
  useEffect(() => () => { onDirtyChange?.(false); onBusyChange?.(false); }, [onDirtyChange, onBusyChange]);
  useEffect(() => {
    if (loaded && focusImportId && focusImportId !== openedFocusId && imports.some(item => item.id === focusImportId)) {
      const task = setTimeout(() => { setSelectedId(focusImportId); setOpenedFocusId(focusImportId); }, 0);
      return () => clearTimeout(task);
    }
  }, [focusImportId, imports, loaded, openedFocusId]);
  const review = useCallback(async () => {
    if (previewMode) return;
    setBusy(true); setError('');
    try {
      const [queue, records] = await Promise.all([
        vaultClient().from('vault_import_queue').select('id,reason,source,source_key,status,identifiers,attempt_count,last_error_code').in('status', VISIBLE_IMPORT_STATUSES).order('created_at', { ascending: false }).limit(100),
        vaultClient().from('vault_records').select('id,title,created_at').is('published_at', null).not('title', 'like', 'ARCHIVED DUPLICATE%').order('created_at', { ascending: false }).limit(50),
      ]);
      if (queue.error || records.error) throw queue.error ?? records.error;
      let queueItems = (queue.data ?? []) as VaultImportReview[];
      if (focusImportId && !queueItems.some(item => item.id === focusImportId)) {
        const focused = await vaultClient().from('vault_import_queue').select('id,reason,source,source_key,status,identifiers,attempt_count,last_error_code').eq('id', focusImportId).in('status', VISIBLE_IMPORT_STATUSES).maybeSingle();
        if (focused.error) throw focused.error;
        if (focused.data) queueItems = [focused.data, ...queueItems];
      }
      if (focusImportId) queueItems = queueItems.slice().sort((left, right) => Number(right.id === focusImportId) - Number(left.id === focusImportId));
      setImports(queueItems);
      setDrafts(((records.data ?? []) as { id: string; title: string; created_at: string }[]).filter(record => !record.title.toUpperCase().startsWith('ARCHIVED DUPLICATE')));
      setLoaded(true);
    } catch { setError('Imports and drafts could not be loaded. Check your staff session and try again.'); }
    finally { setBusy(false); }
  }, [focusImportId, previewMode]);
  const processXero = async () => {
    if (previewMode || busy || !owner) return;
    setBusy(true); setError('');
    try {
      const { error: processError } = await getSupabaseClient().functions.invoke('process-xero-imports', { body: { limit: 10 } });
      if (processError) throw processError;
      await review();
    } catch { setError('Xero invoices could not be checked. Re-open owner security if required, then check the Xero connection.'); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (previewMode) return; const task = setTimeout(() => void review(), 0); return () => clearTimeout(task); }, [review, previewMode]);
  return <View style={styles.stack}>
    <Text style={styles.muted}>{previewMode ? 'Preview only · Fictional invoices. Saving and invitations are disabled.' : 'Private imports and drafts. Reviewing this list does not publish records.'}</Text>
    {owner ? <PrimaryButton disabled={previewMode || busy} loading={busy} label="Check Xero invoice queue" onPress={() => void processXero()} /> : null}
    <PrimaryButton disabled={previewMode || busy} loading={busy} label={loaded ? 'Refresh' : 'Load records'} variant="outline" onPress={() => void review()} />
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {notice ? <View style={styles.card}><Text accessibilityRole="alert" style={styles.message}>{notice}</Text><PrimaryButton label="View awaiting accounts" variant="outline" onPress={() => setActiveTab('waiting')} /></View> : null}
    {loaded && !error ? <>
      <StaffScrollSelect label="Invoice queue" disabled={busy || working} value={activeTab} onChange={value => setActiveTab(importTab(value))} options={[
        { value: 'review', label: `Needs action (${reviewImports.length})` },
        { value: 'waiting', label: `Awaiting account (${waitingImports.length})` },
        { value: 'imported', label: `Imported (${importedItems.length})` },
      ]} />
      <Text style={styles.muted}>{activeTab === 'waiting'
        ? 'Saved privately until the customer account and vehicle are securely matched. Inviting a customer is a separate action.'
        : activeTab === 'imported' ? 'Already added to the matched customer vehicle history.'
          : 'Choose an invoice, check its details, then choose one action.'}</Text>
      <StaffScrollSelect label={activeTab === 'waiting' ? 'Awaiting customer or invoice' : 'Customer or invoice'} disabled={busy || working || !visibleImports.length} value="" placeholder={visibleImports.length ? `Choose from ${visibleImports.length} invoice${visibleImports.length === 1 ? '' : 's'}` : 'No invoices in this queue'} searchable onChange={id => { setSelectedId(id); setEditing(false); }} options={visibleImports.map(item => ({ value: item.id, ...invoiceOption(item) }))} />
      {imports.length >= 100 ? <Text style={styles.muted}>Showing the latest 100 imports. Workshop alerts can open an older invoice directly.</Text> : null}
      {activeTab === 'review' ? <>
      <Text style={styles.title}>Unpublished drafts</Text>
      {!drafts.length ? <Text style={styles.muted}>No unfinished vault drafts.</Text> : <><Text style={styles.muted}>Check the original upload before retrying to avoid duplicates.</Text><StaffScrollSelect label="Unpublished draft" value={draftId} searchable options={drafts.map(item => ({ value: item.id, label: item.title, sublabel: `Draft reference: ${item.id}` }))} onChange={setDraftId} />{drafts.filter(item => item.id === draftId).map(item => <View key={item.id} style={styles.card}><Text style={styles.copy}>{item.title}</Text><Text selectable style={styles.muted}>Draft reference: {item.id}</Text></View>)}</>}
      {drafts.length === 50 ? <Text style={styles.muted}>Showing the latest 50 drafts.</Text> : null}
      </> : null}
    </> : null}
    <StaffModal animationType="slide" visible={Boolean(selected)} onRequestClose={closeInvoice}>
      <View style={styles.sheetSafe}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetSafe}>
          <View style={styles.sheetHeading}><Text accessibilityRole="header" maxFontSizeMultiplier={2} style={[styles.title, styles.sheetTitle]}>Invoice review</Text><PrimaryButton label="Close" disabled={working || busy} onPress={closeInvoice} style={styles.sheetClose} variant="outline" /></View>
          {selected?.status === 'waiting_for_customer' ? <ScrollView contentContainerStyle={styles.sheetContent}><WaitingAccountCard item={selected} onApproveAndInvite={(email, contactId) => { setSelectedId(''); onApproveAndInvite?.(email, contactId); }} owner={owner} previewMode={previewMode} snapshot={snapshot} /></ScrollView>
            : selected?.status === 'imported' ? <ScrollView contentContainerStyle={styles.sheetContent}><CompletedImportCard item={selected} /></ScrollView>
              : selected?.source === 'xero' ? <XeroImportReviewCard key={selected.id} inSheet disabled={busy} previewMode={previewMode} focused={selected.id === focusImportId} item={selected} onBusyChange={setWorking} onDirtyChange={setEditing} onDone={review} onMovedToWaiting={async () => { setSelectedId(''); setEditing(false); setNotice('Invoice saved privately in Awaiting account. No invitation was sent.'); await review(); onRefresh?.(); }} owner={owner} snapshot={snapshot} />
                : selected ? <ScrollView contentContainerStyle={styles.sheetContent}><Text style={styles.copy}>{selected.source}</Text><Text style={styles.muted}>{selected.reason}</Text></ScrollView> : null}
        </KeyboardAvoidingView>
        {discardDialog}
      </View>
    </StaffModal>
  </View>;
}

function invoiceOption(item: VaultImportReview) {
  const details = item.identifiers;
  const name = typeof details.xeroContactName === 'string' ? details.xeroContactName : typeof details.contactName === 'string' ? details.contactName : 'Customer details pending';
  return {
    label: `${name} · ${typeof details.invoiceNumber === 'string' ? details.invoiceNumber : 'Invoice inspection pending'}`,
    sublabel: [details.reference, details.descriptionRegistration, typeof details.totalCents === 'number' && details.currency === 'AUD' ? aud(details.totalCents) : '', item.status.replaceAll('_', ' ')].filter(Boolean).join(' · '),
  };
}

function CompletedImportCard({ item }: { item: VaultImportReview }) {
  const details = item.identifiers;
  const invoice = typeof details.invoiceNumber === 'string' ? details.invoiceNumber : 'Invoice';
  const contact = typeof details.contactName === 'string' ? details.contactName : 'Customer';
  const date = typeof details.invoiceDate === 'string' ? details.invoiceDate : '';
  return <View style={styles.card}>
    <View style={styles.importHeading}><Text style={styles.copy}>Xero invoice · {invoice}</Text><Text style={styles.importStatus}>Imported</Text></View>
    <Text style={styles.muted}>{contact}{date ? ` · ${date}` : ''}{typeof details.totalCents === 'number' && details.currency === 'AUD' ? ` · ${aud(details.totalCents)}` : ''}</Text>
    <Text style={styles.message}>Added to the matched customer vehicle history.</Text>
  </View>;
}

function normalizedEvidence(value: unknown) {
  return typeof value === 'string' ? value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '') : '';
}

function workshopAccountMatch(item: VaultImportReview, snapshot: StaffPortalSnapshot) {
  const details = item.identifiers;
  const referenceTokens = typeof details.reference === 'string'
    ? details.reference.toUpperCase().split(/[^A-Z0-9]+/g).filter(Boolean)
    : [];
  const descriptionRegistration = normalizedEvidence(details.descriptionRegistration);
  const contactName = normalizedEvidence(details.contactName);
  const matches = snapshot.workshopVehicles
    .filter(vehicle => {
      if (vehicle.status !== 'active') return false;
      const registration = normalizedEvidence(vehicle.registration);
      return Boolean(registration) && (referenceTokens.includes(registration) || descriptionRegistration === registration);
    })
    .map(vehicle => ({
      contact: snapshot.workshopContacts.find(contact => contact.id === vehicle.workshop_contact_id && contact.status === 'active'),
      vehicle,
    }))
    .filter((match): match is { contact: NonNullable<typeof match.contact>; vehicle: typeof match.vehicle } =>
      Boolean(match.contact && contactName && normalizedEvidence(match.contact.display_name) === contactName));
  return matches.length === 1 ? matches[0] : null;
}

function waitingAccountInviteContact(item: VaultImportReview, snapshot: StaffPortalSnapshot) {
  const details = item.identifiers;
  const verifiedContactId = typeof details.verifiedWorkshopContactId === 'string' ? details.verifiedWorkshopContactId : '';
  const verifiedVehicleId = typeof details.verifiedWorkshopVehicleId === 'string' ? details.verifiedWorkshopVehicleId : '';
  if (verifiedContactId && verifiedVehicleId) {
    const contact = snapshot.workshopContacts.find(value => value.id === verifiedContactId && value.status === 'active');
    const vehicle = snapshot.workshopVehicles.find(value => value.id === verifiedVehicleId && value.workshop_contact_id === verifiedContactId && value.status === 'active');
    if (contact && vehicle && typeof contact.email === 'string' && /^\S+@\S+\.\S+$/.test(contact.email.trim())) {
      return { id: contact.id, email: contact.email.trim().toLowerCase() };
    }
  }
  const contactName = typeof details.contactName === 'string' ? details.contactName.trim().toUpperCase().replace(/\s+/g, ' ') : '';
  const referenceTokens = typeof details.reference === 'string'
    ? details.reference.toUpperCase().split(/[^A-Z0-9]+/g).filter(Boolean)
    : [];
  const descriptionRegistration = normalizedEvidence(details.descriptionRegistration);
  if (!contactName) return null;

  const emails = snapshot.workshopContacts
    .filter(contact => contact.status === 'active'
      && contact.display_name.trim().toUpperCase().replace(/\s+/g, ' ') === contactName
      && typeof contact.email === 'string'
      && /^\S+@\S+\.\S+$/.test(contact.email.trim()))
    .filter(contact => snapshot.workshopVehicles.some(vehicle => {
      if (vehicle.status !== 'active' || vehicle.workshop_contact_id !== contact.id) return false;
      const registration = normalizedEvidence(vehicle.registration);
      return Boolean(registration) && (referenceTokens.includes(registration) || descriptionRegistration === registration);
    }))
    .map(contact => ({ id: contact.id, email: contact.email!.trim().toLowerCase() }));
  const uniqueContacts = emails.filter((contact, index, all) => all.findIndex(value => value.id === contact.id) === index);
  return uniqueContacts.length === 1 ? uniqueContacts[0] : null;
}

function WaitingAccountCard({ item, onApproveAndInvite, owner, previewMode, snapshot }: {
  item: VaultImportReview;
  onApproveAndInvite?: (email: string, workshopContactId?: string) => void;
  owner: boolean;
  previewMode: boolean;
  snapshot: StaffPortalSnapshot;
}) {
  const details = item.identifiers;
  const name = typeof details.xeroContactName === 'string' && details.xeroContactName.trim()
    ? details.xeroContactName.trim()
    : typeof details.contactName === 'string' && details.contactName.trim()
      ? details.contactName.trim()
      : 'Customer details not yet available';
  const invoice = typeof details.invoiceNumber === 'string' && details.invoiceNumber.trim() ? details.invoiceNumber.trim() : null;
  const reference = typeof details.reference === 'string' && details.reference.trim() ? details.reference.trim() : null;
  const inviteContact = waitingAccountInviteContact(item, snapshot);
  return <View style={styles.card}>
    <Text style={styles.title}>{name}</Text>
    <Text style={styles.copy}>{item.source === 'xero' ? `Xero invoice${invoice ? ` ${invoice}` : ''}` : 'Workshop file'}</Text>
    {reference ? <Text style={styles.muted}>Vehicle / job: {reference}</Text> : null}
    {typeof details.totalCents === 'number' && details.currency === 'AUD' ? <Text style={styles.muted}>{aud(details.totalCents)}{details.invoiceStatus === 'PAID' ? ' · Paid in Xero' : ''}</Text> : null}
    <Text style={styles.importStatus}>Waiting for account match</Text>
    {owner && inviteContact ? <>
      <Text style={styles.muted}>Verified workshop contact: {inviteContact.email}</Text>
      <PrimaryButton disabled={previewMode || !onApproveAndInvite} label={previewMode ? 'Approve and invite customer · Preview only' : 'Approve and invite customer'} onPress={() => onApproveAndInvite?.(inviteContact.email, inviteContact.id)} />
      <Text style={styles.muted}>Review the verified email before approving PSI access.</Text>
    </> : null}
    {owner && !inviteContact ? <Text style={styles.muted}>No single workshop email matches both this customer name and registration. Check the workshop contact before inviting them.</Text> : null}
  </View>;
}

type ImportAction = '' | 'match' | 'waiting' | 'new_customer' | 'xero_only' | 'retry';
const waitingSaveErrors: Record<string, string> = {
  use_existing_app_customer: 'The customer or rego already has a PSI account. Choose Match to an app customer.',
  multiple_workshop_contact_matches: 'More than one workshop customer matches. Select the correct saved workshop customer.',
  multiple_workshop_vehicle_matches: 'More than one workshop vehicle has this rego. Review the existing vehicles first.',
  active_workshop_customer_vehicle_required: 'That rego or customer is already linked. Choose the correct saved workshop customer and vehicle.',
  invoice_registration_does_not_match: 'The rego differs from the one on this invoice. Check the invoice and the vehicle.',
  xero_contact_invoice_mismatch: 'That contact does not own this Xero invoice.',
  inspect_invoice_first: 'Inspect the invoice in Xero to confirm its date and number, then try again.',
  workshop_job_reference_conflict: 'That invoice already has another workshop job. Check its existing vehicle before saving.',
  parts_only_no_workshop_workspace: 'Parts-only invoices do not create workshop folders.',
};
function waitingSaveMessage(result?: Record<string, unknown> | null) {
  return result?.workspaceJobId
    ? 'Saved in Awaiting account. The workshop PC will prepare the vehicle folder on its next sync.'
    : 'Saved privately in Awaiting account.';
}
function waitingSaveError(error: unknown, fallback: string) {
  const message = (error as { message?: string } | null)?.message;
  return message ? waitingSaveErrors[message] ?? fallback : fallback;
}

function XeroImportReviewCard({ disabled, focused, item, onDone, onMovedToWaiting, owner, snapshot, inSheet = false, previewMode = false, onDirtyChange, onBusyChange }: { disabled: boolean; focused: boolean; item: VaultImportReview; onDone: () => Promise<void>; onMovedToWaiting?: () => Promise<void>; owner: boolean; snapshot: StaffPortalSnapshot; inSheet?: boolean; previewMode?: boolean } & ChangeCallbacks) {
  const [customerId, setCustomerId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [importType, setImportType] = useState<'workshop_job' | 'parts_only'>('workshop_job');
  const [confirmed, setConfirmed] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [action, setAction] = useState<ImportAction>('');
  const [waitingContactId, setWaitingContactId] = useState('');
  const [waitingVehicleId, setWaitingVehicleId] = useState('');
  const [waitingConfirmed, setWaitingConfirmed] = useState(false);
  const identifiers = item.identifiers;
  const reference = typeof identifiers.reference === 'string' ? identifiers.reference : '';
  const invoiceNumber = typeof identifiers.invoiceNumber === 'string' && identifiers.invoiceNumber.trim()
    ? identifiers.invoiceNumber
    : ['pending', 'processing', 'matched', 'failed'].includes(item.status) ? 'Awaiting inspection' : 'Number unavailable';
  const invoiceDate = typeof identifiers.invoiceDate === 'string' ? identifiers.invoiceDate : '';
  const totalCents = typeof identifiers.totalCents === 'number' ? identifiers.totalCents : null;
  const invoiceStatus = identifiers.invoiceStatus === 'PAID' ? 'PAID' : identifiers.invoiceStatus === 'AUTHORISED' ? 'ISSUED' : '';
  const amountDueCents = typeof identifiers.amountDueCents === 'number' ? identifiers.amountDueCents : null;
  const contactName = typeof identifiers.contactName === 'string' ? identifiers.contactName : 'Xero contact not loaded';
  const [newWaitingName, setNewWaitingName] = useState(contactName === 'Xero contact not loaded' ? '' : contactName);
  const [newWaitingEmail, setNewWaitingEmail] = useState('');
  const [newWaitingMobile, setNewWaitingMobile] = useState('');
  const [newWaitingRegistration, setNewWaitingRegistration] = useState(typeof identifiers.descriptionRegistration === 'string' ? identifiers.descriptionRegistration : '');
  const [newWaitingYear, setNewWaitingYear] = useState('');
  const [newWaitingMake, setNewWaitingMake] = useState('');
  const [newWaitingModel, setNewWaitingModel] = useState('');
  const [newWaitingConfirmed, setNewWaitingConfirmed] = useState(false);
  const [xeroContact, setXeroContact] = useState<XeroDirectoryContact | null>(null);
  const [showXeroSearch, setShowXeroSearch] = useState(false);
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [prepareFolder, setPrepareFolder] = useState(identifiers.partsOnly !== true);
  const enterWaitingDetails = action === 'new_customer' || (action === 'waiting' && Boolean(xeroContact));
  const vehicles = snapshot.vehicles.filter(vehicle => vehicle.customer_id === customerId && !vehicle.archived_at);
  const waitingMatch = workshopAccountMatch(item, snapshot);
  const activeWorkshopContacts = snapshot.workshopContacts.filter(contact => contact.status === 'active');
  const waitingVehicles = snapshot.workshopVehicles.filter(vehicle => vehicle.status === 'active' && vehicle.workshop_contact_id === waitingContactId);
  const queueEligible = ['needs_review', 'failed'].includes(item.status) && item.reason !== 'invoice_status_requires_review';
  const canMatch = owner && !previewMode && item.status === 'needs_review' && Boolean(invoiceDate && customerId && vehicleId && confirmed);
  const dirty = Boolean(customerId || vehicleId || waitingContactId || waitingVehicleId || confirmed || waitingConfirmed || newWaitingConfirmed
    || importType !== 'workshop_job' || newWaitingEmail || newWaitingMobile || newWaitingYear || newWaitingMake || newWaitingModel
    || newWaitingName !== (contactName === 'Xero contact not loaded' ? '' : contactName)
    || newWaitingRegistration !== (typeof identifiers.descriptionRegistration === 'string' ? identifiers.descriptionRegistration : ''));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => { onBusyChange?.(working || directoryBusy); }, [working, directoryBusy, onBusyChange]);
  useEffect(() => () => { onDirtyChange?.(false); onBusyChange?.(false); }, [onDirtyChange, onBusyChange]);

  const moveToWaiting = async () => {
    if (previewMode || !owner || !waitingMatch || disabled || working || directoryBusy || !['needs_review', 'failed'].includes(item.status)) return;
    setWorking(true); setMessage('');
    try {
      const result = await vaultClient().rpc('save_xero_waiting_workspace', {
        p_queue_id: item.id,
        p_workshop_contact_id: waitingMatch.contact.id,
        p_workshop_vehicle_id: waitingMatch.vehicle.id,
        p_create_workspace: prepareFolder,
      });
      if (result.error) throw result.error;
      setMessage(waitingSaveMessage(result.data));
      await (onMovedToWaiting ?? onDone)();
    } catch (error) {
      setMessage(waitingSaveError(error, 'The invoice could not be saved. Check the workshop customer and rego, then retry.'));
    } finally { setWorking(false); }
  };

  const moveSelectedToWaiting = async () => {
    if (previewMode || !owner || !queueEligible || !waitingConfirmed || !waitingContactId || !waitingVehicleId || disabled || working || directoryBusy) return;
    setWorking(true); setMessage('');
    try {
      const result = await vaultClient().rpc('save_xero_waiting_workspace', {
        p_queue_id: item.id,
        p_workshop_contact_id: waitingContactId,
        p_workshop_vehicle_id: waitingVehicleId,
        p_create_workspace: prepareFolder,
      });
      if (result.error) throw result.error;
      setMessage(waitingSaveMessage(result.data));
      await (onMovedToWaiting ?? onDone)();
    } catch (error) {
      setMessage(waitingSaveError(error, 'The invoice could not be saved. Check the selected workshop customer and vehicle.'));
    } finally { setWorking(false); }
  };

  const createWaitingCustomer = async () => {
    const year = Number(newWaitingYear);
    const validEmail = !newWaitingEmail.trim() || /^\S+@\S+\.\S+$/.test(newWaitingEmail.trim());
    const validContact = Boolean(newWaitingEmail.trim() || newWaitingMobile.replace(/\D/g, '').length >= 6);
    if (previewMode || !owner || !queueEligible || !newWaitingConfirmed || !newWaitingName.trim() || !validEmail || !validContact || !newWaitingRegistration.trim() || !Number.isInteger(year) || year < 1900 || year > 2200 || !newWaitingMake.trim() || !newWaitingModel.trim() || disabled || working || directoryBusy) {
      setMessage('Add the customer name, a valid email or mobile, registration, year, make and model, then confirm the match.');
      return;
    }
    setWorking(true); setMessage('');
    try {
      const result = await vaultClient().rpc('save_xero_waiting_workspace', {
        p_queue_id: item.id,
        p_create_workspace: prepareFolder,
        ...(xeroContact ? { p_xero_contact_id: xeroContact.id } : {}),
        p_details: {
          name: newWaitingName.trim(), email: newWaitingEmail.trim().toLowerCase(),
          mobile: newWaitingMobile.trim(), registration: newWaitingRegistration.trim().toUpperCase(),
          year, make: newWaitingMake.trim(), model: newWaitingModel.trim(),
        },
      });
      if (result.error) throw result.error;
      setMessage(waitingSaveMessage(result.data));
      await (onMovedToWaiting ?? onDone)();
    } catch (error) {
      setMessage(waitingSaveError(error, 'The waiting customer could not be saved. Check the contact, vehicle and invoice details, then retry.'));
    } finally { setWorking(false); }
  };

  const keepInXeroOnly = async () => {
    if (previewMode || !owner || disabled || working || !['needs_review', 'failed'].includes(item.status)) return;
    setWorking(true); setMessage('');
    try {
      const result = await vaultClient().rpc('ignore_xero_import', { p_queue_id: item.id });
      if (result.error) throw result.error;
      setMessage('Kept in Xero only. It will not appear in an app customer’s vault.');
      await onDone();
    } catch {
      setMessage('The invoice was not changed. Re-open owner security and try again.');
    } finally { setWorking(false); }
  };

  const retryInspection = async () => {
    if (previewMode || !owner || disabled || working || !(item.status === 'failed' || item.reason === 'invoice_date_requires_review')) return;
    setWorking(true); setMessage('');
    try {
      const processed = await getSupabaseClient().functions.invoke('process-xero-imports', { body: { queueId: item.id, limit: 1 } });
      if (processed.error) throw processed.error;
      const outcome = processed.data?.results?.[0];
      if (!outcome) throw new Error('xero_retry_unavailable');
      setMessage(outcome.status === 'failed'
        ? 'Xero inspection could not finish. The item remains safe and can be retried.'
        : 'Xero inspection completed. Review the updated invoice details.');
      await onDone();
    } catch {
      setMessage('Xero inspection could not finish. Check the Xero connection, then try again.');
    } finally { setWorking(false); }
  };

  const matchAndImport = async () => {
    if (previewMode || !canMatch || disabled || working) return;
    setWorking(true); setMessage('');
    let matchSaved = false;
    try {
      const selectedVehicle = snapshot.vehicles.find(vehicle => vehicle.id === vehicleId && vehicle.customer_id === customerId && !vehicle.archived_at);
      if (!selectedVehicle) throw new Error('Choose the verified customer vehicle again.');
      const inspection = await getSupabaseClient().functions.invoke('process-xero-imports', { body: { action: 'inspect_invoice', queueId: item.id } });
      if (inspection.error) throw inspection.error;
      if (inspection.data?.error) throw new Error(inspection.data.error);
      // Older workers return an empty queue result for review rows. Keep their
      // existing reference-only flow working while the backend rollout is pending.
      const legacyInspection = !inspection.data?.identifiers && inspection.data?.processed === 0;
      const inspectedDate = legacyInspection ? invoiceDate : inspection.data?.identifiers?.invoiceDate;
      const inspectedNumber = legacyInspection ? invoiceNumber : inspection.data?.identifiers?.invoiceNumber;
      if (typeof inspectedDate !== 'string' || typeof inspectedNumber !== 'string') throw new Error('xero_invoice_details_required');
      const confirmedMatch = importType === 'parts_only'
        ? await vaultClient().rpc('confirm_xero_parts_only_import', { p_queue_id: item.id, p_customer_id: customerId, p_vehicle_id: vehicleId })
        : await (async () => {
          const jobReference = xeroWorkshopJobReference(inspectedNumber, selectedVehicle.registration);
          const job = await createOrFindWorkshopJob({ customerId, vehicleId, reference: jobReference, title: `Xero invoice ${inspectedNumber}`, date: inspectedDate, reuseExistingVehicleDate: true });
          return vaultClient().rpc('confirm_xero_import_match', { p_queue_id: item.id, p_customer_id: customerId, p_job_id: job.id });
        })();
      if (confirmedMatch.error) throw confirmedMatch.error;
      matchSaved = true;
      const processed = await getSupabaseClient().functions.invoke('process-xero-imports', { body: { queueId: item.id, limit: 1 } });
      if (processed.error) throw processed.error;
      const outcome = processed.data?.results?.[0];
      setConfirmed(false);
      setMessage(outcome?.status === 'imported'
        ? importType === 'parts_only'
          ? 'Parts-only invoice published to the verified vehicle. No workshop job or folder was created.'
          : 'Invoice imported and published to the verified vehicle.'
        : 'Match saved. The secure importer will retry this invoice.');
      await onDone();
    } catch (error) { setMessage(xeroImportFailureMessage(error, matchSaved)); }
    finally { setWorking(false); }
  };

  const actionOptions = owner ? [
    ...(item.status === 'needs_review' ? [{ value: 'match', label: 'Match to an app customer' }] : []),
    ...(queueEligible ? [{ value: 'waiting', label: 'Existing workshop customer' }, { value: 'new_customer', label: 'New workshop customer' }] : []),
    ...(item.status === 'failed' || item.reason === 'invoice_date_requires_review' ? [{ value: 'retry', label: 'Retry Xero inspection' }] : []),
    ...(['needs_review', 'failed'].includes(item.status) ? [{ value: 'xero_only', label: 'Keep in Xero only' }] : []),
  ] : [];
  const actionButton = enterWaitingDetails
    ? <PrimaryButton disabled={previewMode || !newWaitingConfirmed || disabled || working || directoryBusy} loading={working} label="Save customer and move invoice to waiting" onPress={() => void createWaitingCustomer()} />
    : action === 'waiting' ? <PrimaryButton disabled={previewMode || disabled || working || directoryBusy || (!waitingMatch && (!waitingConfirmed || !waitingVehicleId))} loading={working} label={waitingMatch ? 'Move to awaiting account' : 'Move selected invoice to waiting'} onPress={() => void (waitingMatch ? moveToWaiting() : moveSelectedToWaiting())} />
      : action === 'match' ? <PrimaryButton disabled={previewMode || !canMatch || disabled || working} loading={working} label={importType === 'parts_only' ? 'Import as parts only' : 'Match and import invoice'} onPress={() => void matchAndImport()} />
        : action === 'retry' ? <PrimaryButton disabled={previewMode || disabled || working} loading={working} label="Retry Xero inspection" onPress={() => void retryInspection()} />
          : action === 'xero_only' ? <PrimaryButton disabled={previewMode || disabled || working} loading={working} label="Keep in Xero only" onPress={() => void keepInXeroOnly()} variant="outline" /> : null;
  const content = <View style={[styles.card, focused && styles.focusedImportCard]}>
    {focused ? <Text style={styles.importStatus}>Opened from workshop alert</Text> : null}
    <View style={styles.importHeading}><Text style={styles.copy}>Xero invoice · {invoiceNumber}</Text><Text style={styles.importStatus}>{item.status.replaceAll('_', ' ')}</Text></View>
    <Text style={styles.muted}>{contactName}{invoiceDate ? ` · ${invoiceDate}` : ''}{totalCents !== null && identifiers.currency === 'AUD' ? ` · ${aud(totalCents)}` : ''}</Text>
    {invoiceStatus ? <Text style={styles.importStatus}>Xero · {invoiceStatus}{amountDueCents !== null && identifiers.currency === 'AUD' ? ` · ${aud(amountDueCents)} due` : ''}</Text> : null}
    {reference ? <Text selectable style={styles.copy}>Xero reference · {reference}</Text> : null}
    {typeof identifiers.descriptionRegistration === 'string' ? <Text style={styles.copy}>Invoice registration · {identifiers.descriptionRegistration}</Text> : null}
    <Text style={styles.muted}>{reviewReason(item.reason)}{item.last_error_code ? ` · ${item.last_error_code.replaceAll('_', ' ')}` : ''}</Text>
    {item.status === 'pending' || item.status === 'matched' || item.status === 'processing' ? <Text style={styles.message}>Secure inspection is queued.</Text> : null}
    {actionOptions.length ? <StaffScrollSelect label="Choose action" disabled={disabled || working || directoryBusy} value={action} options={actionOptions} onChange={value => {
      setAction(value as ImportAction); setConfirmed(false); setWaitingConfirmed(false); setNewWaitingConfirmed(false); setMessage('');
      setXeroContact(null); setShowXeroSearch(false);
      if (xeroContact) { setNewWaitingName(contactName === 'Xero contact not loaded' ? '' : contactName); setNewWaitingEmail(''); setNewWaitingMobile(''); }
    }} /> : null}
    {action === 'waiting' || action === 'new_customer' ? <>
      <PrimaryButton label={showXeroSearch ? 'Close Xero search' : 'Find in Xero'} variant="outline" disabled={disabled || working || directoryBusy || previewMode} onPress={() => setShowXeroSearch(value => !value)} />
      {showXeroSearch ? <StaffXeroDirectory queueId={item.id} disabled={disabled || working || previewMode} onBusyChange={setDirectoryBusy} onContact={value => {
        setXeroContact(value); setNewWaitingName(value.name); setNewWaitingEmail(value.email); setNewWaitingMobile(value.mobile);
        const savedVehicle = waitingMatch?.vehicle;
        setNewWaitingRegistration(value.vehicle?.registration || savedVehicle?.registration || newWaitingRegistration);
        setNewWaitingYear(value.vehicle?.year || (savedVehicle?.year ? String(savedVehicle.year) : newWaitingYear));
        setNewWaitingMake(value.vehicle?.make || savedVehicle?.make || newWaitingMake);
        setNewWaitingModel(value.vehicle?.model || savedVehicle?.model || newWaitingModel);
        setNewWaitingConfirmed(false); setWaitingConfirmed(false); setShowXeroSearch(false); setMessage('');
      }} /> : null}
    </> : null}
    {action === 'waiting' && !enterWaitingDetails ? waitingMatch ? <Text style={styles.message}>Verified workshop match · {waitingMatch.contact.display_name} · {waitingMatch.vehicle.registration}</Text> : <>
      <StaffScrollSelect label="Waiting customer" disabled={disabled || working} value={waitingContactId} options={activeWorkshopContacts.map(contact => ({ value: contact.id, label: contact.display_name, sublabel: contact.email || contact.mobile || 'Workshop customer' }))} searchable onChange={value => { setWaitingContactId(value); setWaitingVehicleId(''); setWaitingConfirmed(false); setMessage(''); }} />
      <StaffScrollSelect label="Waiting vehicle" disabled={disabled || working || !waitingContactId} value={waitingVehicleId} options={waitingVehicles.map(vehicle => ({ value: vehicle.id, label: `${vehicle.year} ${vehicle.make} ${vehicle.model}`, sublabel: vehicle.registration }))} searchable onChange={value => { setWaitingVehicleId(value); setWaitingConfirmed(false); setMessage(''); }} />
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: waitingConfirmed }} disabled={disabled || working || !waitingVehicleId} onPress={() => setWaitingConfirmed(value => !value)} style={styles.confirm}>
        <Ionicons color={colors.accent} name={waitingConfirmed ? 'checkbox' : 'square-outline'} size={25} />
        <Text style={styles.confirmText}>I checked the Xero contact and registration. This invoice belongs to the selected workshop customer and vehicle.</Text>
      </Pressable>
    </> : null}
    {enterWaitingDetails ? <>
      {xeroContact ? <Text style={styles.message}>Xero contact · {xeroContact.name}</Text> : null}
      {xeroContact && (!newWaitingRegistration || !newWaitingYear || !newWaitingMake || !newWaitingModel)
        ? <Text style={styles.muted}>Check the rego and fill in any vehicle details that are still blank.</Text> : null}
      <Field label="Customer name"><FormInput editable={!disabled && !working} maxLength={160} onChangeText={setNewWaitingName} value={newWaitingName} /></Field>
      <Field hint="Email or mobile is required" label="Email"><FormInput autoCapitalize="none" editable={!disabled && !working} keyboardType="email-address" maxLength={160} onChangeText={setNewWaitingEmail} value={newWaitingEmail} /></Field>
      <Field hint="Email or mobile is required" label="Mobile"><FormInput editable={!disabled && !working} keyboardType="phone-pad" maxLength={40} onChangeText={setNewWaitingMobile} value={newWaitingMobile} /></Field>
      <Field label="Registration"><FormInput autoCapitalize="characters" editable={!disabled && !working} maxLength={20} onChangeText={setNewWaitingRegistration} value={newWaitingRegistration} /></Field>
      <Field label="Year"><FormInput editable={!disabled && !working} keyboardType="number-pad" maxLength={4} onChangeText={value => setNewWaitingYear(value.replace(/\D/g, ''))} value={newWaitingYear} /></Field>
      <Field label="Make"><FormInput editable={!disabled && !working} maxLength={80} onChangeText={setNewWaitingMake} value={newWaitingMake} /></Field>
      <Field label="Model"><FormInput editable={!disabled && !working} maxLength={100} onChangeText={setNewWaitingModel} value={newWaitingModel} /></Field>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: newWaitingConfirmed }} disabled={disabled || working} onPress={() => setNewWaitingConfirmed(value => !value)} style={styles.confirm}>
        <Ionicons color={colors.accent} name={newWaitingConfirmed ? 'checkbox' : 'square-outline'} size={25} />
        <Text style={styles.confirmText}>I checked these details against the customer and invoice. Save this as a workshop customer waiting for an app account.</Text>
      </Pressable>
    </> : null}
    {action === 'waiting' || action === 'new_customer' ? <>
      {identifiers.partsOnly !== true ? <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: prepareFolder }} disabled={disabled || working || directoryBusy}
        onPress={() => setPrepareFolder(value => !value)} style={styles.confirm}>
        <Ionicons color={colors.accent} name={prepareFolder ? 'checkbox' : 'square-outline'} size={25} />
        <Text style={styles.confirmText}>Prepare a desktop folder for this workshop visit</Text>
      </Pressable> : null}
      <Text style={styles.muted}>The customer, invoice and rewards wait for their verified PSI app account.</Text>
    </> : null}
    {action === 'match' ? <>
      <StaffScrollSelect label="Customer" disabled={disabled || working} value={customerId} options={customerOptions(snapshot)} searchable onChange={value => { setCustomerId(value); setVehicleId(''); setConfirmed(false); setMessage(''); }} />
      <StaffScrollSelect label="Vehicle" disabled={disabled || working || !customerId} value={vehicleId} options={vehicles.map(vehicle => ({ value: vehicle.id, label: `${vehicle.year} ${vehicle.make} ${vehicle.model}`, sublabel: vehicle.registration }))} searchable onChange={value => { setVehicleId(value); setConfirmed(false); setMessage(''); }} />
      <View accessibilityRole="radiogroup" style={styles.choices}>
        <Choice disabled={disabled || working} label="Workshop job" selected={importType === 'workshop_job'} onPress={() => { setImportType('workshop_job'); setConfirmed(false); setMessage(''); }} />
        <Choice disabled={disabled || working} label="Parts only" selected={importType === 'parts_only'} onPress={() => { setImportType('parts_only'); setConfirmed(false); setMessage(''); }} />
      </View>
      {importType === 'parts_only' ? <Text style={styles.muted}>Use this for a parts sale with no PSI workshop job. It adds the invoice to this vehicle’s app and portal history without creating a booking, workshop job or desktop folder.</Text> : null}
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: confirmed }} disabled={disabled || working || !vehicleId} onPress={() => setConfirmed(value => !value)} style={styles.confirm}>
        <Ionicons color={colors.accent} name={confirmed ? 'checkbox' : 'square-outline'} size={25} />
        <Text style={styles.confirmText}>{importType === 'parts_only'
          ? 'I checked the Xero contact, customer and registration. This is a parts-only sale with no PSI workshop job. Import this invoice to that vehicle.'
          : 'I checked the Xero contact, customer and vehicle. The invoice registration or PSI job reference identifies this vehicle. Import this invoice to that vehicle.'}</Text>
      </Pressable>
    </> : null}
    {action === 'xero_only' ? <Text style={styles.message}>This removes the invoice from the app import queue. The original remains in Xero. No customer vault record is created.</Text> : null}
    {action === 'retry' ? <Text style={styles.message}>Inspect this existing invoice again. Its customer history is preserved.</Text> : null}
    {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}
    {!inSheet ? actionButton : null}
  </View>;
  return inSheet ? <View style={styles.sheetSafe}>
    <ScrollView automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>{content}</ScrollView>
    {actionButton ? <View style={styles.sheetFooter}>{actionButton}</View> : null}
  </View> : content;
}

export function StaffPerformanceAccess({ onDirtyChange, onBusyChange, previewMode = false }: {
  snapshot: StaffPortalSnapshot;
  customerId?: string;
  previewMode?: boolean;
} & ChangeCallbacks) {
  useEffect(() => {
    onDirtyChange?.(false);
    onBusyChange?.(false);
  }, [onBusyChange, onDirtyChange]);
  return <View style={styles.stack}>
    <Text style={styles.copy}>{previewMode ? 'Preview only · Customer account access cannot be changed here.' : 'Customers create and verify their own PSI account. Completing their account starts their one-time 14-day Performance+ trial without payment or automatic renewal.'}</Text>
    <Text style={styles.muted}>The workshop PC can prepare an account-optional job folder using the customer, vehicle and registration. It keeps the files private and waiting locally.</Text>
    <Text style={styles.muted}>When the customer completes their own account and vehicle, a matching registration plus either verified email or exact name and mobile links the prepared job automatically. The watcher then uploads the waiting files.</Text>
    <Text style={styles.muted}>Creating the workshop folder does not start the 14-day countdown.</Text>
  </View>;
}

function displayName(customer: StaffPortalSnapshot['customers'][number]) {
  return [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email;
}

function reviewReason(reason: string) {
  if (reason === 'verified_customer_link_required') return 'Customer and vehicle confirmation required before this sales invoice can be added.';
  if (reason === 'invoice_status_requires_review') return 'This invoice is not currently issued or paid in Xero. Review its Xero status before adding it to a customer account.';
  if (reason === 'invoice_date_requires_review') return 'Xero did not provide a valid invoice date. Review the invoice in Xero, then retry the secure inspection.';
  if (reason === 'job_reference_required') return 'An exact PSI job reference or vehicle registration is required.';
  return reason.replaceAll('_', ' ');
}
function customerOptions(snapshot: StaffPortalSnapshot) {
  return [...snapshot.customers].sort((a, b) => displayName(a).localeCompare(displayName(b), 'en-AU')).map(c => ({ value: c.user_id, label: displayName(c), sublabel: c.email }));
}
function Choice({ label, selected, onPress, disabled = false }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={onPress} style={[styles.choice, selected && styles.selected]}><Text style={[styles.copy, selected && styles.selectedText]}>{label}</Text></Pressable>;
}
function UploadAction({ label, hint, icon, primary = false, disabled, onPress }: { label: string; hint: string; icon: keyof typeof Ionicons.glyphMap; primary?: boolean; disabled: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.uploadAction, primary && styles.selected, disabled && styles.uploadDisabled]}>
    <Text style={[styles.uploadText, primary && styles.selectedText]}>Upload</Text>
    <Ionicons accessible={false} color={primary ? colors.ink : colors.white} name={icon} size={22} />
  </Pressable>;
}
const styles = StyleSheet.create({
  stack: { gap: spacing.md },
  sheetSafe: { flex: 1, backgroundColor: colors.ink },
  sheetHeading: { borderBottomWidth: 1, borderColor: colors.line, padding: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  sheetTitle: { flex: 1, minWidth: 0 },
  sheetClose: { flexShrink: 0, minHeight: 48 },
  sheetContent: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
  sheetFooter: { padding: spacing.md, borderTopWidth: 1, borderColor: colors.line, backgroundColor: colors.panel },
  reviewTabs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  reviewTab: { flexGrow: 1, flexBasis: 140, minHeight: 48, borderWidth: 1, borderColor: colors.line, borderRadius: 8, padding: spacing.sm, justifyContent: 'center' },
  card: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, backgroundColor: colors.panel, padding: spacing.md, gap: spacing.md },
  focusedImportCard: { borderColor: colors.accent, borderWidth: 2 },
  reviewAlert: { borderWidth: 1, borderColor: colors.danger, borderLeftWidth: 4, borderRadius: 12, backgroundColor: colors.panel, padding: spacing.md, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  reviewAlertCopy: { flex: 1, minWidth: 0, gap: 3 },
  reviewAlertTitle: { color: colors.danger, fontSize: 15, lineHeight: 21, fontWeight: '900' },
  review: { gap: spacing.md, paddingVertical: spacing.sm },
  waitingPanel: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, backgroundColor: colors.inkSoft, padding: spacing.md, gap: spacing.sm },
  title: { color: colors.white, fontSize: 16, fontWeight: '700', flexShrink: 1 },
  copy: { color: colors.white, fontSize: 14, lineHeight: 21, flexShrink: 1 },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 21, flexShrink: 1 },
  message: { color: colors.accent, fontSize: 14, lineHeight: 21 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  uploadActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  uploadAction: { flexGrow: 1, flexBasis: 120, minHeight: 52, borderWidth: 1.5, borderColor: colors.lineLight, padding: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  uploadText: { color: colors.white, fontSize: 16, fontWeight: '800', flexShrink: 1 },
  uploadDisabled: { opacity: 0.55 },
  importHeading: { alignItems: 'flex-start', flexDirection: 'row', gap: spacing.sm, justifyContent: 'space-between' },
  importStatus: { color: colors.accent, fontSize: 11, fontWeight: '800', textTransform: 'uppercase' },
  choice: { borderWidth: 1, borderColor: colors.line, borderRadius: 8, padding: spacing.sm, minHeight: 44, justifyContent: 'center', flexShrink: 1 },
  selected: { backgroundColor: colors.accent, borderColor: colors.accent },
  selectedText: { color: colors.ink },
  confirm: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: spacing.sm, minHeight: 44 },
  confirmText: { color: colors.silver, flex: 1, fontSize: 14, lineHeight: 21 },
  notes: { minHeight: 100 },
});
