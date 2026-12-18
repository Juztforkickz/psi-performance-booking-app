import { diagnosticsSummary } from '@/lib/diagnostics';
import { Ionicons } from '@expo/vector-icons';
import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Image, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Field, FormInput, PrimaryButton } from '@/components/ui';
import { StaffRecordWorkflow } from '@/components/staff-record-workflow';
import { StaffQuickRecords, StaffTodayJobs, StaffVehicleFinder, type QuickView } from '@/components/staff-quick-records';
import { StaffQuickUpload } from '@/components/staff-quick-upload';
import { StaffVehicleHistory } from '@/components/staff-vehicle-history';
import { StaffPerformanceAccess, StaffVaultReview } from '@/components/staff-vault-publisher';
import { StaffXeroConnection } from '@/components/staff-xero-connection';
import { StaffBookingReview } from '@/components/staff-booking-review';
import { StaffBankDepositStatus } from '@/components/staff-bank-deposit-status';
import { StaffEventsManager } from '@/components/staff-events-manager';
import { StaffCarSalesManager } from '@/components/staff-car-sales-manager';
import { StaffServiceCompletion } from '@/components/staff-service-completion';
import { StaffWorkshopJob } from '@/components/staff-workshop-job';
import { StaffWorkshopCustomers } from '@/components/staff-workshop-customers';
import { StaffHistoryImports } from '@/components/staff-history-imports';
import { StaffModal } from '@/components/staff-modal';
import { colors, spacing } from '@/constants/brand';
import { useResponsiveLayout } from '@/hooks/use-responsive-layout';
import { useCustomerProfilePhotoUri } from '@/hooks/use-customer-profile-photo-uri';
import { useProfileDoubleTap } from '@/hooks/use-profile-double-tap';
import { formatAustralianDate, formatAustralianDateTime } from '@/lib/australian-date';
import { CUSTOMER_AUTH } from '@/lib/customer-auth';
import { accountDeletionErrorMessage } from '@/lib/deletion-errors';
import { ASK_PSI_STAGE } from '@/lib/ask-psi-stage';
import { bookingArchiveStartedAt, bookingNextStep, bookingViewFromParam, organizeStaffBookings, STAFF_BOOKING_VIEWS, type StaffBookingView } from '@/lib/staff-booking-queue';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';
import { useCustomerAuth } from '@/lib/customer-auth-context';
import { useNotifications } from '@/lib/notifications';
import { isWorkshopNotification, notificationDestination, staffNotificationDestination } from '@/lib/notification-navigation';
import { STAFF_PORTAL_PREVIEW_NOTIFICATIONS } from '@/lib/staff-portal-preview';
import { StaffEventsPreview } from '@/components/staff-events-preview';
import { resolveStaffSection, STAFF_SECTIONS, staffTabForSection, type StaffSection } from '@/lib/staff-navigation';
import type { QuickVehicle } from '@/lib/staff-quick-upload';
import { useStaffNavigation } from '@/lib/staff-navigation-context';
import { useStaffExitGuard } from '@/hooks/use-staff-exit-guard';
import { useStaffDiscardConfirmation } from '@/hooks/use-staff-discard-confirmation';
import {
  beginStaffTotpEnrollment,
  completeCustomerAccountDeletion,
  inviteCustomer,
  loadStaffVehiclePhotoUrls,
  loadStaffPortalAccess,
  processBookingIntegrationJobs,
  type BookingIntegrationRunResult,
  type CustomerInvitationResult,
  type StaffPortalAccess,
  type StaffPortalSnapshot,
  type StaffTotpEnrollment,
  verifyStaffTotp,
} from '@/lib/staff-portal';

type LoadState =
  | { access: null; status: 'error' | 'loading'; userId: string | null }
  | { access: StaffPortalAccess; status: 'ready'; userId: string };

const BOOKING_STATUS_LABELS: Record<StaffPortalSnapshot['bookings'][number]['state'], string> = {
  cancelled: 'Cancelled',
  completed: 'Completed',
  confirmed: 'Confirmed',
  date_approved: 'Date approved',
  date_proposed: 'Date proposed',
  pending_staff_review: 'Pending review',
};

const INTEGRATION_JOB_LABELS: Record<StaffPortalSnapshot['integrationJobs'][number]['job_kind'], string> = {
  notify_customer_booking_confirmed: 'Email customer · booking confirmed',
  notify_customer_cancelled: 'Email customer · request cancelled',
  notify_customer_date_approved: 'Email customer · date approved',
  notify_customer_date_proposed: 'Email customer · alternative date',
  notify_customer_request_received: 'Email customer · request received',
  notify_customer_service_due: 'Email customer · service due soon',
  notify_psi_booking_confirmed: 'Email PSI · booking confirmed',
  notify_psi_request_received: 'Email PSI · new request',
  sync_google_calendar_confirmed: 'Google Calendar · confirmed booking',
  sync_google_calendar_cancelled: 'Google Calendar · remove cancelled booking',
};

type HistoryPeriod = { label: string; value: string };
const portalFrame = { borderWidth: 1, borderColor: colors.line, borderRadius: 10 };

export default function StaffPortalScreen() {
  const router = useRouter();
  const auth = useCustomerAuth();
  const { horizontalPadding } = useResponsiveLayout();
  const [loadState, setLoadState] = useState<LoadState>({ access: null, status: 'loading', userId: null });
  const [refreshNonce, setRefreshNonce] = useState(0);

  const refreshStaffAccess = () => {
    // Keep an already verified workspace mounted while refreshing its snapshot.
    // Replacing it with the access gate loses scroll position and form feedback.
    setLoadState((current) => current.status === 'ready' && current.userId === auth.user?.id
      ? current
      : { access: null, status: 'loading', userId: auth.user?.id ?? null });
    setRefreshNonce((current) => current + 1);
  };

  useEffect(() => {
    if (!CUSTOMER_AUTH.enabled || auth.status !== 'signed_in') return;
    let active = true;
    const userId = auth.user?.id;
    if (!userId) return;
    void loadStaffPortalAccess()
      .then((access) => {
        if (active) setLoadState({ access, status: 'ready', userId });
      })
      .catch(() => {
        if (active) setLoadState({ access: null, status: 'error', userId });
      });
    return () => {
      active = false;
    };
  }, [auth.sessionRevision, auth.status, auth.user?.id, refreshNonce]);

  if (!CUSTOMER_AUTH.enabled) {
    return (
      <PortalState
        actionLabel="Preview workshop portal"
        copy="Explore the redesigned workshop with fictional enquiries, customers and records. No sign-in is needed for the design preview."
        onAction={() => router.replace('/portal-preview')}
        title="Explore the workshop portal"
      />
    );
  }
  if (auth.status === 'loading') return <PortalState copy="Restoring the protected session…" loading title="Checking staff access" />;
  if (auth.status !== 'signed_in') {
    return (
      <PortalState
        actionLabel="Open secure sign in"
        copy="Sign in with an approved PSI staff email before this private workspace can check staff access."
        onAction={() => router.push({ pathname: '/account', params: { returnTo: '/staff' } })}
        title="Staff sign in required"
      />
    );
  }
  if (loadState.status === 'loading' || loadState.userId !== auth.user?.id) return <PortalState copy="Checking the staff allowlist and MFA level…" loading title="Checking staff access" />;
  if (loadState.status === 'error') {
    return (
      <PortalState
        actionLabel="Try again"
        copy="Staff access could not be verified. No workshop records were loaded."
        onAction={refreshStaffAccess}
        title="Staff portal unavailable"
      />
    );
  }
  const access = loadState.access;
  if (!access) {
    return <PortalState copy="Staff access could not be verified. No workshop records were loaded." title="Staff portal unavailable" />;
  }
  if (access.kind === 'access_denied') {
    return <PortalState copy="This account is not an active PSI staff identity. No workshop records were loaded." title="Access denied" />;
  }
  if (access.kind === 'mfa_required') {
    return (
      <StaffMfaGate
        access={access}
        onVerified={refreshStaffAccess}
      />
    );
  }

  return (
    <StaffWorkspace
      horizontalPadding={horizontalPadding}
      onRefresh={refreshStaffAccess}
      role={access.staff.role}
      snapshot={access.snapshot}
      verifiedTotpFactors={access.verifiedTotpFactors}
    />
  );
}

function StaffMfaGate({
  access,
  onVerified,
}: {
  access: Extract<StaffPortalAccess, { kind: 'mfa_required' }>;
  onVerified: () => void;
}) {
  const router = useRouter();
  const { horizontalPadding } = useResponsiveLayout();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [enrollment, setEnrollment] = useState<StaffTotpEnrollment | null>(null);
  const [showManualKey, setShowManualKey] = useState(false);
  const verifiedFactor = access.verifiedTotpFactors[0];

  const beginEnrollment = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setEnrollment(await beginStaffTotpEnrollment());
      setCode('');
      setShowManualKey(false);
    } catch {
      setError('Authenticator setup could not be started. No workshop records were loaded.');
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    const factorId = enrollment?.factorId ?? verifiedFactor?.id;
    if (!factorId || !/^\d{6}$/.test(code.replace(/\s/gu, ''))) {
      setError('Enter the current six-digit code from your authenticator app.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await verifyStaffTotp(factorId, code);
      setCode('');
      setEnrollment(null);
      onVerified();
    } catch {
      setError('That authenticator code could not be verified. Wait for a fresh code and try again.');
    } finally {
      setBusy(false);
    }
  };

  const qrUri = enrollment ? normalizeQrCodeUri(enrollment.qrCode) : '';
  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <ScrollView contentContainerStyle={[styles.mfaScroll, { paddingHorizontal: horizontalPadding }]} keyboardShouldPersistTaps="handled">
        <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.back}>
          <Text style={styles.backText}>← Back</Text>
        </Pressable>
        <Ionicons color={colors.accent} name="shield-checkmark" size={42} />
        <Text style={styles.stateTitle}>Authenticator verification required</Text>
        <Text style={styles.stateCopy}>
          Your PSI staff identity is active. A separate authenticator code is required before any workshop-wide customer records can load.
        </Text>

        <View style={styles.mfaCard}>
          {verifiedFactor ? (
            <>
              <Text style={styles.mfaKicker}>Registered authenticator</Text>
              <Text style={styles.mfaTitle}>{verifiedFactor.friendlyName}</Text>
              <Text style={styles.mfaCopy}>Open the authenticator app already linked to this PSI staff account and enter its current code.</Text>
            </>
          ) : enrollment ? (
            <>
              <Text style={styles.mfaKicker}>Private staff setup</Text>
              <Text style={styles.mfaTitle}>Connect an authenticator app</Text>
              <Text style={styles.mfaCopy}>Scan this QR code from Google Authenticator, Microsoft Authenticator, 1Password or another TOTP app. Do not photograph or share this setup key.</Text>
              {Platform.OS === 'web' ? <View style={styles.qrFrame}><Image accessibilityLabel="PSI staff authenticator QR code" source={{ uri: qrUri }} style={styles.qrImage} /></View> : null}
              {Platform.OS !== 'web' ? <PrimaryButton label="Open authenticator app" onPress={() => void Linking.openURL(enrollment.uri)} variant="outline" /> : null}
              <Text style={styles.manualLabel}>Manual setup key</Text>
              {showManualKey ? (
                <Text selectable style={styles.manualSecret}>{enrollment.secret}</Text>
              ) : (
                <PrimaryButton label="Show manual key" onPress={() => setShowManualKey(true)} variant="outline" />
              )}
            </>
          ) : (
            <>
              <Text style={styles.mfaKicker}>Private staff setup</Text>
              <Text style={styles.mfaTitle}>Protect workshop access</Text>
              <Text style={styles.mfaCopy}>Set up a time-based authenticator before opening customer-wide records. The setup secret is shown once and is never stored by this app.</Text>
              <PrimaryButton label="Set up authenticator" loading={busy} onPress={() => void beginEnrollment()} />
            </>
          )}

          {verifiedFactor || enrollment ? (
            <Field error={error} hint="The code changes approximately every 30 seconds" label="Six-digit authenticator code">
              <FormInput
                autoComplete="one-time-code"
                error={error}
                keyboardType="number-pad"
                maxLength={6}
                onChangeText={(value) => {
                  setCode(value.replace(/\D/gu, ''));
                  setError('');
                }}
                placeholder="000000"
                value={code}
              />
            </Field>
          ) : null}
          {error && !verifiedFactor && !enrollment ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
          {verifiedFactor || enrollment ? <PrimaryButton label="Verify and open staff portal" loading={busy} onPress={() => void verify()} /> : null}
        </View>
        <Text style={styles.footer}>NO CUSTOMER RECORDS LOAD BEFORE AAL2 · SETUP DETAILS STAY IN MEMORY ONLY</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function normalizeQrCodeUri(qrCode: string) {
  const svgDataPrefix = 'data:image/svg+xml;utf-8,';
  if (qrCode.startsWith(svgDataPrefix)) {
    return `${svgDataPrefix}${encodeURIComponent(qrCode.slice(svgDataPrefix.length))}`;
  }
  if (qrCode.trimStart().startsWith('<svg')) {
    return `${svgDataPrefix}${encodeURIComponent(qrCode)}`;
  }
  return qrCode;
}

function PortalState({
  actionLabel,
  copy,
  loading = false,
  onAction,
  title,
}: {
  actionLabel?: string;
  copy: string;
  loading?: boolean;
  onAction?: () => void;
  title: string;
}) {
  const router = useRouter();
  const { horizontalPadding } = useResponsiveLayout();
  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <View style={[styles.state, { paddingHorizontal: horizontalPadding }]}>
        {loading ? <ActivityIndicator color={colors.accent} size="large" /> : <Ionicons color={colors.accent} name="shield-checkmark" size={42} />}
        {!loading ? <Text style={styles.stateTitle}>{title}</Text> : null}
        {!loading ? <Text style={styles.stateCopy}>{copy}</Text> : null}
        {actionLabel && onAction ? <PrimaryButton label={actionLabel} onPress={onAction} /> : null}
        {!loading ? <PrimaryButton label="Back" onPress={() => router.back()} variant="outline" /> : null}
      </View>
    </SafeAreaView>
  );
}

export function StaffWorkspace({
  horizontalPadding,
  onRefresh,
  previewMode = false,
  role,
  snapshot,
  verifiedTotpFactors,
}: {
  horizontalPadding: number;
  onRefresh: () => void;
  previewMode?: boolean;
  role: 'owner' | 'staff';
  snapshot: StaffPortalSnapshot;
  verifiedTotpFactors: Extract<StaffPortalAccess, { kind: 'ready' }>['verifiedTotpFactors'];
}) {
  const router = useRouter();
  const liveNotifications = useNotifications();
  const [previewReadIds, setPreviewReadIds] = useState<string[]>([]);
  const notifications = useMemo(() => {
    if (!previewMode) return liveNotifications;
    const previewEvents = STAFF_PORTAL_PREVIEW_NOTIFICATIONS.map(event => ({ ...event, read_at: previewReadIds.includes(event.id) ? event.created_at : null }));
    return {
      ...liveNotifications,
      events: previewEvents,
      staffUnreadCount: previewEvents.filter(event => !event.read_at && isWorkshopNotification(event)).length,
      customerUnreadCount: previewEvents.filter(event => !event.read_at && !isWorkshopNotification(event)).length,
      pushStatus: 'unsupported' as const,
      markRead: async (id: string) => { setPreviewReadIds(ids => ids.includes(id) ? ids : [...ids, id]); },
      refresh: async () => {},
    };
  }, [liveNotifications, previewMode, previewReadIds]);
  const portalProfilePhotoUri = useCustomerProfilePhotoUri();
  const params = useLocalSearchParams<{ section?: string; bookingId?: string; customerId?: string; historyImportId?: string; importId?: string; importView?: string; vehicleId?: string; tool?: string; view?: string; jobId?: string; draftId?: string; recordView?: QuickView }>();
  const section = resolveStaffSection(params.section);
  const { registerNavigationHandler } = useStaffNavigation();
  const { confirmDiscard, discardDialog } = useStaffDiscardConfirmation();
  const [actionNotice, setActionNotice] = useState('');
  const [notificationSaving, setNotificationSaving] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const focusedNote = useRef<number | null>(null);
  const noteFrame = useRef<number | null>(null);
  const revealNote = useCallback(() => {
    if (Platform.OS === 'web') return;
    if (noteFrame.current !== null) cancelAnimationFrame(noteFrame.current);
    noteFrame.current = requestAnimationFrame(() => {
      noteFrame.current = null;
      if (focusedNote.current !== null) scrollRef.current?.scrollResponderScrollNativeHandleToKeyboard(focusedNote.current, 72, true);
    });
  }, []);
  const focusNote = useCallback((target: number | null) => { focusedNote.current = target; if (target !== null && Keyboard.isVisible()) revealNote(); }, [revealNote]);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', revealNote);
    return () => { shown.remove(); if (noteFrame.current !== null) cancelAnimationFrame(noteFrame.current); };
  }, [revealNote]);
  const [recordDirty, setRecordDirty] = useState(false);
  const [recordBusy, setRecordBusy] = useState(false);
  const [bookingDirty, setBookingDirty] = useState(false);
  const [bookingBusy, setBookingBusy] = useState(false);
  const [holdingClock, setHoldingClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setHoldingClock(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [completionDirty, setCompletionDirty] = useState(false);
  const [completionBusy, setCompletionBusy] = useState(false);
  const [eventDirty, setEventDirty] = useState(false);
  const [eventBusy, setEventBusy] = useState(false);
  const [carSaleDirty, setCarSaleDirty] = useState(false);
  const [carSaleBusy, setCarSaleBusy] = useState(false);
  const [importDirty, setImportDirty] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [deletionDrafts, setDeletionDrafts] = useState<Record<string, boolean>>({});
  const [deletionActions, setDeletionActions] = useState<Record<string, boolean>>({});
  const [activeDeletionId, setActiveDeletionId] = useState('');
  const reportDeletionDirty = useCallback((id: string, value: boolean) => setDeletionDrafts(previous => previous[id] === value ? previous : { ...previous, [id]: value }), []);
  const reportDeletionBusy = useCallback((id: string, value: boolean) => setDeletionActions(previous => previous[id] === value ? previous : { ...previous, [id]: value }), []);
  const [bookingSearch, setBookingSearch] = useState('');
  const requestedBookingView = paramValue(params.view);
  const bookingFilter = bookingViewFromParam(requestedBookingView);
  const [bookingPage, setBookingPage] = useState(0);
  const [expandedBookingDetailsId, setExpandedBookingDetailsId] = useState<string | null>(null);
  const [bookingActionId, setBookingActionId] = useState<string | null>(null);
  const bookingPanel = bookingActionId === paramValue(params.bookingId) ? 'actions' : 'enquiry';
  const setBookingPanel = (panel: 'enquiry' | 'actions') => setBookingActionId(panel === 'actions' ? paramValue(params.bookingId) : null);
  const [alertRole, setAlertRole] = useState<'workshop' | 'customer'>('workshop');
  const [requestedAlertPage, setAlertPage] = useState(0);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerPage, setCustomerPage] = useState(0);
  const [expandedArchivedVehicleId, setExpandedArchivedVehicleId] = useState<string | null>(null);
  const [invitationSearch, setInvitationSearch] = useState('');
  const [invitationPage, setInvitationPage] = useState(0);
  const [deletionFilter, setDeletionFilter] = useState<'pending' | 'history'>('pending');
  const [deletionPage, setDeletionPage] = useState(0);
  const recordBackRef = useRef<(() => void) | null>(null);
  const [recordHasSteps, setRecordHasSteps] = useState(false);
  const registerRecordBack = useCallback((handler: (() => void) | null) => { recordBackRef.current = handler; setRecordHasSteps(Boolean(handler)); }, []);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditPage, setAuditPage] = useState(0);
  const connectionTool = ['xero', 'calendar', 'payments', 'uploads'].includes(paramValue(params.tool)) ? paramValue(params.tool) : '';

  const [integrationBusy, setIntegrationBusy] = useState(false);
  const [integrationResult, setIntegrationResult] = useState<BookingIntegrationRunResult | null>(null);
  const [integrationError, setIntegrationError] = useState('');
  const [invitationEmail, setInvitationEmail] = useState('');
  const [invitationBusy, setInvitationBusy] = useState(false);
  const [invitationError, setInvitationError] = useState('');
  const [invitationNotice, setInvitationNotice] = useState('');
  const [latestInvitation, setLatestInvitation] = useState<CustomerInvitationResult['invitation'] | null>(null);
  const [selectedInvitationContactId, setSelectedInvitationContactId] = useState('');
  const [vehiclePhotoUris, setVehiclePhotoUris] = useState<Record<string, string>>({});
  const [auditPeriod, setAuditPeriod] = useState('');
  const [integrationHistoryOpen, setIntegrationHistoryOpen] = useState(false);
  const [invitationListOpen, setInvitationListOpen] = useState(false);
  const [integrationPeriod, setIntegrationPeriod] = useState('');
  const holdingByBooking = new Map(snapshot.bookingHolding.map(entry => [entry.booking_request_id, entry]));
  const bookingQueues = organizeStaffBookings(snapshot.bookings, snapshot.bookingHolding, holdingClock);
  const invoiceQueues = {
    needs: snapshot.vaultImports.filter(item => ['failed', 'needs_review'].includes(item.status)),
    waiting: snapshot.vaultImports.filter(item => item.status === 'waiting_for_customer'),
    imported: snapshot.vaultImports.filter(item => item.status === 'imported'),
  };
  const waitingIntegrationJobs = snapshot.integrationJobs.filter((job) => ['blocked_configuration', 'failed', 'pending', 'processing'].includes(job.status));
  const activeWorkshopContacts = snapshot.workshopContacts.filter(contact => contact.status === 'active');
  const completedIntegrationJobs = snapshot.integrationJobs.filter((job) => ['cancelled', 'succeeded'].includes(job.status));
  const auditPeriods = useMemo(() => historyPeriods(snapshot.auditEvents.map((event) => event.occurred_at)), [snapshot.auditEvents]);
  const integrationPeriods = useMemo(() => historyPeriods(completedIntegrationJobs.map((job) => job.completed_at ?? job.created_at)), [completedIntegrationJobs]);
  const selectedAuditPeriod = resolveHistoryPeriod(auditPeriod, auditPeriods);
  const selectedIntegrationPeriod = resolveHistoryPeriod(integrationPeriod, integrationPeriods);
  const filteredAuditEvents = snapshot.auditEvents.filter(event => historyPeriodValue(event.occurred_at) === selectedAuditPeriod && matchesSearch(`${humanize(event.table_name)} ${humanize(event.action)} ${event.actor_kind}`, auditSearch));
  const visibleAuditEvents = filteredAuditEvents.slice(auditPage * 8, auditPage * 8 + 8);
  const visibleIntegrationHistory = completedIntegrationJobs.filter((job) => historyPeriodValue(job.completed_at ?? job.created_at) === selectedIntegrationPeriod).slice(0, 24);
  const visibleInvitations = (latestInvitation
    ? [latestInvitation, ...snapshot.invitations.filter((invitation) => invitation.id !== latestInvitation.id)]
    : snapshot.invitations)
    .slice()
    .sort((left, right) => invitationCustomerLabel(left.email, snapshot.customers).localeCompare(invitationCustomerLabel(right.email, snapshot.customers), 'en-AU'));
  const matchingInvitations = visibleInvitations.filter(invitation => matchesSearch(`${invitationCustomerLabel(invitation.email, snapshot.customers)} ${invitation.email}`, invitationSearch));
  const awaitingInvitations = matchingInvitations.filter(invitation => invitation.status === 'pending_profile');
  const readyInvitations = matchingInvitations.filter(invitation => invitation.status === 'profile_complete');
  const selectedInvitationContact = activeWorkshopContacts.find(contact => contact.id === selectedInvitationContactId);
  const vehiclesByCustomer = useMemo(() => {
    const grouped = new Map<string, StaffPortalSnapshot['vehicles']>();
    snapshot.vehicles.forEach((vehicle) => grouped.set(vehicle.customer_id, [...(grouped.get(vehicle.customer_id) ?? []), vehicle]));
    return grouped;
  }, [snapshot.vehicles]);
  const archivedVehiclesByCustomer = useMemo(() => {
    const grouped = new Map<string, StaffPortalSnapshot['archivedVehicles']>();
    snapshot.archivedVehicles.forEach((vehicle) => grouped.set(vehicle.customer_id, [...(grouped.get(vehicle.customer_id) ?? []), vehicle]));
    return grouped;
  }, [snapshot.archivedVehicles]);
  const lookupCustomerOptions = useMemo(() => snapshot.customers
    .slice()
    .sort((left, right) => customerName(left).localeCompare(customerName(right), 'en-AU'))
    .map((customer) => ({ label: customerName(customer), sublabel: customer.email, value: customer.user_id })), [snapshot.customers]);
  const filteredCustomerOptions = lookupCustomerOptions.filter(option => matchesSearch(`${option.label} ${option.sublabel} ${[...(vehiclesByCustomer.get(option.value) ?? []), ...(archivedVehiclesByCustomer.get(option.value) ?? [])].map(v => `${v.registration} ${v.make} ${v.model}`).join(' ')}`, customerSearch));
  const selectedLookupCustomer = section === 'customers' ? snapshot.customers.find(customer => customer.user_id === paramValue(params.customerId)) : undefined;
  const selectedLookupVehicles = selectedLookupCustomer ? vehiclesByCustomer.get(selectedLookupCustomer.user_id) ?? [] : [];
  const selectedArchivedVehicles = selectedLookupCustomer ? archivedVehiclesByCustomer.get(selectedLookupCustomer.user_id) ?? [] : [];
  const workshopAlerts = notifications.events.filter(event => !event.read_at && isWorkshopNotification(event));
  const customerAlerts = notifications.events.filter(event => !event.read_at && !isWorkshopNotification(event));
  const filteredAlerts = alertRole === 'workshop' ? workshopAlerts : customerAlerts;
  const alertPage = Math.min(requestedAlertPage, Math.max(0, Math.ceil(filteredAlerts.length / 4) - 1));
  const pendingDeletions = snapshot.accountDeletionRequests.filter(request => request.status !== 'completed');
  const filteredDeletions = snapshot.accountDeletionRequests.filter(request => deletionFilter === 'pending' ? request.status !== 'completed' : request.status === 'completed');
  const selectedBooking = section === 'bookings' ? STAFF_BOOKING_VIEWS.flatMap(view => bookingQueues[view]).find(b => b.id === paramValue(params.bookingId)) : undefined;
  const hasSelectedBooking = Boolean(selectedBooking);
  const selectedBookingArchived = selectedBooking ? bookingQueues.archive.some(booking => booking.id === selectedBooking.id) : false;
  const bookingDetailsOpen = Boolean(selectedBooking && expandedBookingDetailsId === selectedBooking.id);
  const filteredBookings = bookingQueues[bookingFilter].filter(booking => {
    const customer = snapshot.customers.find(c => c.user_id === booking.customer_id);
    const vehicle = [...snapshot.vehicles, ...snapshot.archivedVehicles].find(v => v.id === booking.vehicle_id);
    return matchesSearch(`${customerName(customer)} ${customer?.email ?? ''} ${vehicle?.registration ?? ''} ${vehicle?.make ?? ''} ${vehicle?.model ?? ''}`, bookingSearch);
  });
  const visibleBookings = filteredBookings.slice(bookingPage * 8, bookingPage * 8 + 8);
  const actionBusy = notificationSaving || recordBusy || bookingBusy || completionBusy || eventBusy || carSaleBusy || importBusy || invitationBusy || integrationBusy || Object.values(deletionActions).some(Boolean);
  const dirty = recordDirty || bookingDirty || completionDirty || eventDirty || carSaleDirty || importDirty || Boolean(invitationEmail.trim()) || Object.values(deletionDrafts).some(Boolean);
  const confirmLeaving = useCallback((action: () => void) => {
    if (actionBusy) {
      setActionNotice('Please wait for the current action to finish.');
      return;
    }
    const leave = () => { setRecordDirty(false); setBookingDirty(false); setCompletionDirty(false); setEventDirty(false); setCarSaleDirty(false); setImportDirty(false); setInvitationEmail(''); setSelectedInvitationContactId(''); setDeletionDrafts({}); setActionNotice(''); action(); };
    if (!dirty) { leave(); return; }
    confirmDiscard(leave);
  }, [actionBusy, confirmDiscard, dirty]);
  useStaffExitGuard({ dirty, busy: actionBusy, onConfirmLeave: confirmLeaving });
  const navigate = useCallback((next: StaffSection, extra: Record<string, string> = {}, afterNavigate?: () => void) => {
    confirmLeaving(() => {
      if (next !== 'bookings' || extra.bookingId !== paramValue(params.bookingId)) {
        setBookingActionId(null);
        setExpandedBookingDetailsId(null);
      }
      const resetBookingView = next === 'bookings' && !extra.bookingId && (section !== 'bookings' || Boolean(extra.view));
      if (resetBookingView) {
        setBookingSearch(''); setBookingPage(0);
      }
      const nextBookingView = bookingViewFromParam(extra.view ?? '');
      router.setParams({ section: next, bookingId: '', customerId: '', historyImportId: '', importId: '', importView: '', vehicleId: '', tool: '', jobId: '', draftId: '', recordView: '', ...extra, view: next === 'bookings' ? resetBookingView ? nextBookingView : bookingFilter : '' });
      afterNavigate?.();
    });
  }, [bookingFilter, confirmLeaving, params.bookingId, router, section]);
  const openQuickUpload = (target: QuickVehicle, visit?: { jobId?: string; bookingId?: string }) => navigate('records', {
    ...target, tool: 'quick', jobId: visit?.jobId || '', bookingId: visit?.bookingId || '',
  });
  const openQuickLibrary = (target: QuickVehicle, visit?: { jobId?: string }) => navigate('records', { ...target, jobId: visit?.jobId || '' });
  const recordTool = paramValue(params.tool);
  const recordViewValue = paramValue(params.recordView);
  const recordView = recordViewValue === 'drafts' || recordViewValue === 'attention' ? recordViewValue : 'recent';
  const recordCustomer = snapshot.customers.find(item => item.user_id === paramValue(params.customerId));
  const recordVehicle = snapshot.vehicles.find(item => item.id === paramValue(params.vehicleId) && item.customer_id === recordCustomer?.user_id);
  const recordVehicleTarget = useMemo(() => recordVehicle && recordCustomer ? { customerId: recordCustomer.user_id, vehicleId: recordVehicle.id } : undefined, [recordCustomer, recordVehicle]);
  const recordRouteKey = [recordTool, recordView, params.customerId, params.vehicleId, params.bookingId, params.jobId, params.draftId].join(':');
  const pressPortalProfile = useProfileDoubleTap(() => navigate('settings'), () => confirmLeaving(() => router.replace('/')), role === 'owner' && !previewMode);
  const openVerifiedCustomerInvitation = useCallback((email: string, workshopContactId = '') => {
    navigate('invitations', {}, () => {
      setInvitationEmail(email.trim().toLowerCase());
      setSelectedInvitationContactId(workshopContactId);
      setInvitationError('');
      setInvitationNotice('');
      setLatestInvitation(null);
    });
  }, [navigate]);
  const openPortalAlert = useCallback((event: (typeof notifications.events)[number]) => {
    void notifications.markRead(event.id).catch(() => undefined);
    if (event.ask_psi_conversation_id && !previewMode) {
      confirmLeaving(() => router.push(notificationDestination(event).href));
      return;
    }
    const staffDestination = staffNotificationDestination(event);
    if (staffDestination) {
      navigate(staffDestination.section, staffDestination.params);
    } else if (previewMode) {
      navigate(event.deep_link === '/events' ? 'events' : 'bookings', event.booking_request_id ? { bookingId: event.booking_request_id } : {});
    } else if (event.deep_link === '/events') {
      confirmLeaving(() => router.push('/events'));
    } else if (event.deep_link === '/customer-cars-for-sale') {
      confirmLeaving(() => router.push('/customer-cars-for-sale'));
    } else {
      confirmLeaving(() => router.push('/bookings'));
    }
  }, [confirmLeaving, navigate, notifications, previewMode, router]);
  const goBack = useCallback(() => {
    if (section === 'records' && recordBackRef.current) { recordBackRef.current(); return; }
    if (section === 'records' && recordTool && recordVehicleTarget) {
      navigate('records', recordVehicleTarget);
      return;
    }
    if (hasSelectedBooking) navigate('bookings', { view: bookingFilter });
    else if (section === 'customers' && params.customerId) navigate('customers');
    else if (section === 'connections' && connectionTool) navigate('connections');
    else if (staffTabForSection(section) !== section) navigate(staffTabForSection(section));
    else navigate('dashboard');
  }, [bookingFilter, connectionTool, hasSelectedBooking, navigate, params.customerId, recordTool, recordVehicleTarget, section]);
  useFocusEffect(useCallback(() => registerNavigationHandler(navigate), [navigate, registerNavigationHandler]));
  const scrollKey = [section, paramValue(params.bookingId), paramValue(params.customerId), paramValue(params.importId), paramValue(params.tool), recordRouteKey, bookingFilter, bookingPage, customerPage, auditPage, deletionPage, alertPage].join(':');
  useEffect(() => { scrollRef.current?.scrollTo({ y: scrollPositions.current.get(scrollKey) ?? 0, animated: false }); }, [scrollKey]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (section === 'dashboard') confirmLeaving(() => router.replace('/'));
      else goBack();
      return true;
    });
    return () => listener.remove();
  }, [confirmLeaving, goBack, router, section]));


  useEffect(() => {
    if (previewMode || section !== 'customers') return;
    let active = true;
    void loadStaffVehiclePhotoUrls(snapshot.vehicleFiles)
      .then((urls) => {
        if (active) setVehiclePhotoUris(urls);
      })
      .catch(() => {
        if (active) setVehiclePhotoUris({});
      });
    return () => { active = false; };
  }, [previewMode, section, snapshot.vehicleFiles]);

  const processIntegrationQueue = async () => {
    if (previewMode || integrationBusy) return;
    setIntegrationBusy(true);
    setIntegrationError('');
    try {
      const result = await processBookingIntegrationJobs();
      setIntegrationResult(result);
    } catch {
      setIntegrationError('Delivery status could not be confirmed. Refresh before retrying.');
    } finally {
      setIntegrationBusy(false);
    }
  };

  const approveCustomerAccess = async () => {
    if (previewMode || invitationBusy) return;
    const normalizedEmail = invitationEmail.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
      setInvitationError('Enter the customer’s complete email address.');
      setInvitationNotice('');
      return;
    }
    setInvitationBusy(true);
    setInvitationError('');
    setInvitationNotice('');
    try {
      const result = await inviteCustomer(normalizedEmail, selectedInvitationContact?.id);
      setLatestInvitation(result.invitation);
      if (REVIEW_ENVIRONMENT.enabled) {
        setInvitationEmail('');
        setSelectedInvitationContactId('');
        setInvitationNotice(`${result.invitation.email} was recorded in the sandbox. No email was sent.`);
      } else if (result.invitation.status === 'profile_complete') {
        setInvitationEmail('');
        setSelectedInvitationContactId('');
        setInvitationNotice(`${result.invitation.email} already has a completed PSI account. Any selected workshop history has been linked.`);
      } else if (result.emailDelivery.status === 'sent') {
        setInvitationEmail('');
        setSelectedInvitationContactId('');
        setInvitationNotice(`Invitation email sent to ${result.invitation.email}. They will remain in Awaiting setup until they complete their PSI account.`);
      } else {
        setInvitationError('PSI access was approved, but the invitation email was not delivered. Check the email service, then press Send app invitation again.');
      }
      onRefresh();
    } catch {
      setInvitationError(REVIEW_ENVIRONMENT.enabled ? 'Use demo1@example.invalid through demo5@example.invalid for fictional invitations. No real email is sent.' : 'Customer access could not be approved. Check the email, confirm your authenticator session is current, then try again. No public registration was opened.');
    } finally {
      setInvitationBusy(false);
    }
  };

  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <View style={styles.workspaceHeader}>
        <View style={[styles.headerIdentity, { paddingHorizontal: horizontalPadding }]}>
          <Ionicons color={colors.accent} name="construct-outline" size={23} />
          <View style={styles.flex}>
            <Text style={styles.workspaceBrand}>PSI Workshop</Text>
            <Text style={styles.workspaceStatus}>{previewMode ? 'Preview · Sample data' : `${REVIEW_ENVIRONMENT.enabled ? 'Demo' : 'Live'} · ${role === 'owner' ? 'Owner' : 'Staff'}`}</Text>
          </View>
          {previewMode ? <Pressable accessibilityRole="button" accessibilityLabel="Close portal preview" onPress={() => confirmLeaving(() => router.replace('/'))} style={styles.headerButton}><Ionicons name="close-outline" color={colors.accent} size={23} /></Pressable> : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Portal settings" accessibilityHint={role === 'owner' && !previewMode ? 'Tap for portal settings. Tap twice quickly to return to your customer account.' : undefined} onPress={pressPortalProfile} style={styles.headerButton}>
            {portalProfilePhotoUri ? <Image source={{ uri: portalProfilePhotoUri }} style={styles.headerAvatar} /> : <Ionicons color={colors.accent} name="settings-outline" size={23} />}
          </Pressable>
        </View>
      </View>
      <KeyboardAvoidingView enabled={Platform.OS === 'android'} behavior="height" style={styles.flex}>
      <ScrollView ref={scrollRef} onScroll={event => scrollPositions.current.set(scrollKey, event.nativeEvent.contentOffset.y)} scrollEventThrottle={100} automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} contentContainerStyle={[styles.workspaceContent, { paddingHorizontal: horizontalPadding, paddingBottom: spacing.xl * 4 }]} keyboardShouldPersistTaps="handled">
        <View style={styles.pageHeading}>
          {section !== 'dashboard' ? <Pressable accessibilityRole="button" accessibilityLabel="Back in workshop portal" onPress={goBack} style={styles.pageBack}><Ionicons name="chevron-back" color={colors.accent} size={22} /></Pressable> : null}
          <Text accessibilityRole="header" style={styles.pageTitle}>{selectedBooking ? 'Booking details' : selectedLookupCustomer ? 'Customer details' : connectionTool ? { xero: 'Xero invoices', calendar: 'Email & Calendar', payments: 'Payments', uploads: 'PC uploads' }[connectionTool] : section === 'dashboard' ? 'Find a vehicle' : section === 'records' && recordTool === 'quick' ? 'Add to vehicle' : STAFF_SECTIONS[section].title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh this workspace" disabled={actionBusy} onPress={() => confirmLeaving(() => { onRefresh(); void notifications.refresh().catch(() => setActionNotice('Alerts could not be refreshed. Please try again.')); })} style={styles.headerButton}><Ionicons name="refresh-outline" color={colors.accent} size={21} /></Pressable>
        </View>
        {actionNotice ? <Text accessibilityRole="alert" style={styles.cardMeta}>{actionNotice}</Text> : null}

        {section === 'dashboard' ? <>
          <StaffVehicleFinder snapshot={snapshot} previewMode={previewMode} onOpen={openQuickUpload} />
          <StaffTodayJobs snapshot={snapshot} previewMode={previewMode} onOpen={openQuickUpload} onDrafts={() => navigate('records', { recordView: 'drafts' })} />
          <PortalAlertSummary customerCount={notifications.customerUnreadCount} onPress={() => navigate('alerts')} statusLabel={previewMode ? 'Sample workshop and account updates' : Platform.OS === 'web' ? 'Workshop and account updates' : notifications.pushStatus === 'ready' ? 'Device registered' : 'Set up alerts on this phone'} staffCount={notifications.staffUnreadCount} />
          <Text style={styles.groupLabel}>Booking requests</Text>
          <Text style={styles.cardCopy}>These three stages contain customer booking requests only.</Text>
          <View style={styles.dashboardMetrics}>
            <DashboardMetric label="Needs action" value={bookingQueues.needs.length} onPress={() => navigate('bookings', { view: 'needs' })} />
            <DashboardMetric label="Actioned" value={bookingQueues.actioned.length} onPress={() => navigate('bookings', { view: 'actioned' })} />
            <DashboardMetric label="Booked" value={bookingQueues.booked.length} onPress={() => navigate('bookings', { view: 'booked' })} />
          </View>
          <Text style={styles.groupLabel}>Invoice records</Text>
          <Text style={styles.cardCopy}>Xero invoices are tracked separately from bookings.</Text>
          <View style={styles.dashboardMetrics}>
            <DashboardMetric label="Needs review" value={invoiceQueues.needs.length} onPress={() => navigate('imports', { importView: 'review' })} />
            <DashboardMetric label="Waiting account" value={invoiceQueues.waiting.length} onPress={() => navigate('imports', { importView: 'waiting' })} />
            <DashboardMetric label="Imported" value={invoiceQueues.imported.length} onPress={() => navigate('imports', { importView: 'imported' })} />
          </View>
          {snapshot.historyImports.some(item => ['paid', 'in_progress', 'needs_information'].includes(item.status)) ? <WorkspaceLink title="History import requests" detail={`${snapshot.historyImports.filter(item => ['paid', 'in_progress', 'needs_information'].includes(item.status)).length} paid request${snapshot.historyImports.filter(item => ['paid', 'in_progress', 'needs_information'].includes(item.status)).length === 1 ? '' : 's'} to review`} icon="archive-outline" onPress={() => navigate('history_imports')} /> : null}
          <PrimaryButton label="All record tools" onPress={() => navigate('records', { tool: 'classic' })} />
          <WorkspaceLink title="Find customer or vehicle" detail="Search name, email or registration" icon="search-outline" onPress={() => navigate('customers')} />
          {activeWorkshopContacts.length ? <WorkspaceLink title="Workshop-only customers" detail={`${activeWorkshopContacts.length} phone or walk-in customer${activeWorkshopContacts.length === 1 ? '' : 's'} awaiting an account match`} icon="git-merge-outline" onPress={() => navigate('workshop_customers')} /> : null}
          {waitingIntegrationJobs.length || (role === 'owner' && pendingDeletions.length) ? <>
            <Text style={styles.groupLabel}>Needs attention</Text>
            {waitingIntegrationJobs.length ? <WorkspaceLink title="Email & Calendar" detail={`${waitingIntegrationJobs.length} deliveries to check`} icon="mail-outline" onPress={() => navigate('connections', { tool: 'calendar' })} /> : null}
            {role === 'owner' && pendingDeletions.length ? <WorkspaceLink title="Account requests" detail={`${pendingDeletions.length} awaiting review`} icon="person-circle-outline" onPress={() => navigate('deletion')} /> : null}
          </> : <Text style={styles.cardCopy}>No other items need attention.</Text>}
        </> : null}

        {section === 'alerts' ? <>
          <View style={[styles.notificationSetup, notifications.pushStatus === 'ready' && styles.notificationSetupReady]}>
            <Ionicons color={notifications.pushStatus === 'ready' ? colors.success : colors.accent} name={notifications.pushStatus === 'ready' ? 'notifications' : 'notifications-outline'} size={24} />
            <View style={styles.flex}>
              <Text style={styles.cardTitle}>{previewMode || REVIEW_ENVIRONMENT.enabled ? 'Sample alerts' : Platform.OS === 'web' ? 'Your workshop inbox' : notifications.pushStatus === 'ready' ? 'Device registered' : 'Turn on device alerts'}</Text>
              <Text style={styles.cardCopy}>{previewMode || REVIEW_ENVIRONMENT.enabled ? 'Open an alert to explore its enquiry. No messages are sent from this preview.' : Platform.OS === 'web' ? 'Enable phone banners and sounds from the installed PSI app.' : notifications.pushStatus === 'ready' ? 'Delivery follows your sound preference and phone notification settings.' : 'Register this phone to receive new enquiry notifications.'}</Text>
            </View>
          </View>
          {notifications.pushStatus !== 'ready' && !previewMode && !REVIEW_ENVIRONMENT.enabled && Platform.OS !== 'web' ? <PrimaryButton label={notificationSaving ? 'Enabling alerts…' : 'Enable device alerts'} loading={notificationSaving} onPress={() => {
            setNotificationSaving(true);
            setActionNotice('');
            void notifications.enablePush()
              .then(() => setActionNotice('Device alerts are enabled on this phone.'))
              .catch((error) => setActionNotice(portalNotificationError(error)))
              .finally(() => setNotificationSaving(false));
          }} /> : null}
          <View accessibilityRole="tablist" accessibilityLabel="Alert inbox" style={styles.filterRow}>{(['workshop', 'customer'] as const).map(inbox => <Pressable key={inbox} accessibilityRole="tab" accessibilityState={{ selected: alertRole === inbox }} accessibilityLabel={inbox === 'workshop' ? `Workshop alerts, ${notifications.staffUnreadCount} unread` : `My account alerts, ${notifications.customerUnreadCount} unread`} onPress={() => { setAlertRole(inbox); setAlertPage(0); }} style={[styles.filterButton, styles.alertInboxTab, alertRole === inbox && styles.filterSelected]}><AlertCountBadge color={inbox === 'workshop' ? '#2D9CDB' : '#D92D20'} label={inbox === 'workshop' ? 'Workshop' : 'My account'} value={inbox === 'workshop' ? notifications.staffUnreadCount : notifications.customerUnreadCount} compact /></Pressable>)}</View>
          <View style={styles.sectionHeadingRow}>
            <Text style={styles.cardCopy}>{filteredAlerts.length} unread</Text>
            {filteredAlerts.length ? <Pressable accessibilityRole="button" style={styles.inlineAction} onPress={() => void Promise.all(filteredAlerts.map(event => notifications.markRead(event.id))).catch(() => setActionNotice('Could not update read status. Please try again.'))}><Text style={styles.inlineActionText}>Mark inbox read</Text></Pressable> : null}
          </View>
          {filteredAlerts.length ? filteredAlerts.slice(alertPage * 4, alertPage * 4 + 4).map(event => <PortalAlertRow color={alertRole === 'workshop' ? '#2D9CDB' : '#D92D20'} event={event} key={event.id} onPress={() => openPortalAlert(event)} />) : <EmptyState>You’re up to date in this inbox.</EmptyState>}
          <Pagination page={alertPage} pageSize={4} total={filteredAlerts.length} onChange={setAlertPage} />
          <WorkspaceLink title={previewMode ? 'About this preview' : 'All alerts & preferences'} detail={previewMode ? 'Sample data and available controls' : 'Read history, sounds and notification choices'} icon="options-outline" onPress={() => previewMode ? navigate('settings') : confirmLeaving(() => router.push('/alerts'))} />
        </> : null}

        {section === 'bookings' ? selectedBooking ? <>
          {!selectedBookingArchived ? <View accessibilityRole="tablist" accessibilityLabel="Booking detail view" style={styles.filterRow}>{(['enquiry', 'actions'] as const).map(panel => <Pressable key={panel} accessibilityRole="tab" accessibilityState={{ selected: bookingPanel === panel }} onPress={() => confirmLeaving(() => setBookingPanel(panel))} style={[styles.filterButton, styles.detailTab, bookingPanel === panel && styles.filterSelected]}><Text style={[styles.filterText, { textAlign: 'center' }]}>{panel === 'enquiry' ? 'Enquiry & contact' : 'Workshop actions'}</Text></Pressable>)}</View> : null}
          {[selectedBooking].map((booking) => {
          const vehicle = [...snapshot.vehicles, ...snapshot.archivedVehicles].find((item) => item.id === booking.vehicle_id);
          const customer = snapshot.customers.find((item) => item.user_id === booking.customer_id);
          return (
            <View key={booking.id} style={styles.card}>
              <View style={styles.cardHeading}>
                <Text style={styles.cardTitle}>{booking.booking_type === 'diagnostics' ? 'Diagnostics & Repairs' : booking.booking_type === 'dyno' ? 'Dyno tuning' : 'Service & report'}</Text>
                <Text style={styles.badge}>{BOOKING_STATUS_LABELS[booking.state]}</Text>
              </View>
              <Text style={styles.cardPrimary}>{customerName(customer)}</Text>
              <Text style={styles.cardCopy}>{vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model} · ${vehicle.registration}` : 'Vehicle record unavailable'}</Text>
              <Text style={styles.cardMeta}>{booking.approved_date ? `Workshop date ${formatDate(booking.approved_date)}` : booking.preferred_date ? `Requested ${formatDate(booking.preferred_date)}` : 'Flexible date'}</Text>
              {!selectedBookingArchived && customer && vehicle && !vehicle.archived_at && vehicle.customer_id === booking.customer_id && ['confirmed', 'completed'].includes(booking.state) ?
                <PrimaryButton label="Add photos, PDF or note" onPress={() => openQuickUpload({ customerId: booking.customer_id, vehicleId: booking.vehicle_id }, { bookingId: booking.id })} /> : null}
              {selectedBookingArchived ? <Text style={styles.cardMeta}>30-day portal archive since {formatAustralianDateTime(bookingArchiveStartedAt(booking, holdingByBooking.get(booking.id))!)}. This portal view is read-only and closes after 30 days; customer, payment and workshop records are retained.</Text> : null}
              {bookingPanel === 'enquiry' || selectedBookingArchived ? <>
              <View style={styles.contactPanel}>
                <View style={styles.flex}>
                  <Text selectable style={styles.contactValue}>{customer?.email ?? 'Email not supplied'}</Text>
                  <Text selectable style={styles.contactValue}>{customer?.mobile || 'Mobile not supplied'}</Text>
                </View>
                {!selectedBookingArchived ? <View style={styles.contactActions}>
                  {customer?.email ? <ContactAction icon="mail-outline" label="Email customer" disabled={previewMode} onPress={() => void openCustomerEmail(customer.email, booking.id, booking.request_notes).catch(() => setActionNotice('No email app could be opened. Copy the email address above to reply.'))} /> : null}
                  {customer?.mobile ? <ContactAction icon="call-outline" label="Call" disabled={previewMode} onPress={() => void Linking.openURL(`tel:${customer.mobile!.replace(/[^+\d]/g, '')}`).catch(() => setActionNotice('No phone app could be opened. Copy the phone number above.'))} /> : null}
                </View> : null}
              </View>
              <Text style={styles.enquiryLabel}>Customer enquiry</Text>
              <Text style={styles.enquiryCopy}>{booking.request_notes || 'No additional enquiry notes supplied.'}</Text>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: bookingDetailsOpen }} onPress={() => setExpandedBookingDetailsId(bookingDetailsOpen ? null : selectedBooking.id)} style={styles.disclosure}>
                <Text style={styles.inlineActionText}>Visit details & notes</Text><Ionicons name={bookingDetailsOpen ? 'chevron-up' : 'chevron-down'} color={colors.accent} size={18} />
              </Pressable>
              {bookingDetailsOpen ? <View style={styles.detailStack}>
                {booking.approved_date && booking.preferred_date ? <Text style={styles.contextLine}>Originally requested {formatDate(booking.preferred_date)}</Text> : null}
                {bookingContextLines(booking.request_context).map((line, index) => <Text key={`${booking.id}-context-${index}`} style={styles.contextLine}>{line}</Text>)}
                {booking.staff_note ? <Text style={styles.staffNote}>PSI note · {booking.staff_note}</Text> : <Text style={styles.contextLine}>No staff note added.</Text>}
              </View> : null}
              {!selectedBookingArchived ? <PrimaryButton label="Open workshop actions" onPress={() => setBookingPanel('actions')} /> : null}
              </> : <>
              <StaffBookingReview previewMode={previewMode} booking={booking} onRefresh={onRefresh} onDirtyChange={setBookingDirty} onBusyChange={setBookingBusy} onNoteFocus={focusNote} />
              {!previewMode ? <StaffBankDepositStatus bookingId={booking.id} bookingState={booking.state} /> : null}
              {!previewMode ? <StaffWorkshopJob key={booking.id} booking={booking} vehicle={vehicle} /> : null}
              {previewMode ? booking.state === 'confirmed' ? <PreviewNotice title="Complete service">Record completed work and publish it to this vehicle. Completion is disabled in the design preview.</PreviewNotice> : ['cancelled', 'completed'].includes(booking.state) ? <PreviewNotice title="Archived booking">This visit is kept in the booking history.</PreviewNotice> : null : <StaffServiceCompletion
                booking={booking}
                onDirtyChange={setCompletionDirty}
                onBusyChange={setCompletionBusy}
                customerLabel={customerName(customer)}
                onRefresh={onRefresh}
                vehicleLabel={vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model} · ${vehicle.registration}` : 'Vehicle record unavailable'}
              />}
              </>}
            </View>
          );
        })}

          <WorkspaceLink title="All record tools" icon="add-circle-outline" onPress={() => navigate('records', { tool: 'classic', customerId: selectedBooking.customer_id, vehicleId: selectedBooking.vehicle_id })} />
        </> : <>
          <View accessibilityRole="tablist" accessibilityLabel="Booking stage" style={styles.filterRow}>{STAFF_BOOKING_VIEWS.map(filter => <Pressable key={filter} accessibilityRole="tab" accessibilityState={{ selected: bookingFilter === filter }} onPress={() => { router.setParams({ view: filter }); setBookingPage(0); }} style={[styles.filterButton, styles.bookingQueueTab, bookingFilter === filter && styles.filterSelected]}><Text style={styles.filterText}>{filter === 'needs' ? 'Needs action' : filter === 'actioned' ? 'Actioned' : filter === 'booked' ? 'Booked' : '30-day archive'} ({bookingQueues[filter].length})</Text></Pressable>)}</View>
          {bookingFilter === 'archive' ? <Text style={styles.cardCopy}>Finished bookings leave this portal view after 30 days. Customer, payment and workshop records are retained. Older test bookings already placed in the holding folder remain separate.</Text> : null}
          <Field label="Find booking"><FormInput value={bookingSearch} onChangeText={v => { setBookingSearch(v); setBookingPage(0); }} placeholder="Customer, registration or vehicle" /></Field>
          <Text style={styles.cardCopy}>{filteredBookings.length} booking{filteredBookings.length === 1 ? '' : 's'} in this view</Text>
          {visibleBookings.length ? visibleBookings.map(booking => {
            const customer = snapshot.customers.find(c => c.user_id === booking.customer_id);
            const vehicle = [...snapshot.vehicles, ...snapshot.archivedVehicles].find(v => v.id === booking.vehicle_id);
            return <BookingQueueCard key={booking.id} booking={booking} customer={customerName(customer)} vehicle={vehicle ? `${vehicle.make} ${vehicle.model} · ${vehicle.registration}` : 'Vehicle unavailable'} view={bookingFilter} held={holdingByBooking.has(booking.id)} archiveStartedAt={bookingArchiveStartedAt(booking, holdingByBooking.get(booking.id))} onPress={() => navigate('bookings', { bookingId: booking.id })} />;
          }) : <EmptyState>{bookingFilter === 'needs' ? 'All caught up. New requests will appear here.' : 'No bookings match this view.'}</EmptyState>}
          <Pagination page={bookingPage} total={filteredBookings.length} onChange={setBookingPage} />
        </> : null}

        {section === 'customers' ? <>
          {selectedLookupCustomer ? <>
              <View style={styles.lookupCustomerCard}>
                <View style={styles.lookupIdentity}>
                  <View style={styles.lookupInitials}><Text style={styles.lookupInitialsText}>{customerInitials(selectedLookupCustomer)}</Text></View>
                  <View style={styles.flex}>
                    <Text style={styles.cardTitle}>{customerName(selectedLookupCustomer)}</Text>
                    <Text selectable style={styles.cardCopy}>{selectedLookupCustomer.email}</Text>
                    {selectedLookupCustomer.mobile ? <Text selectable style={styles.cardCopy}>{selectedLookupCustomer.mobile}</Text> : null}
                  </View>
                </View>
                <View style={[styles.contactActions, { marginTop: 14 }]}><ContactAction icon="mail-outline" label="Email customer" disabled={previewMode} onPress={() => void Linking.openURL(`mailto:${selectedLookupCustomer.email}`).catch(() => setActionNotice('No email app could be opened. Copy the email address above.'))} />{selectedLookupCustomer.mobile ? <ContactAction icon="call-outline" label="Call" disabled={previewMode} onPress={() => void Linking.openURL(`tel:${selectedLookupCustomer.mobile!.replace(/[^+\d]/g, '')}`).catch(() => setActionNotice('No phone app could be opened. Copy the phone number above.'))} /> : null}</View>
              </View>
                <Text style={styles.groupLabel}>Vehicles</Text>
                <View style={styles.vehicleList}>
                  {selectedLookupVehicles.length === 0 ? <Text style={styles.cardMeta}>No active vehicles.</Text> : selectedLookupVehicles.map((vehicle) => (
                    <View key={vehicle.id} style={styles.vehicleRow}>
                      {vehiclePhotoUris[vehicle.id] ? (
                        <Image accessibilityLabel={`Private customer photo of ${vehicle.year} ${vehicle.make} ${vehicle.model}`} resizeMode="contain" source={{ uri: vehiclePhotoUris[vehicle.id] }} style={styles.vehiclePhoto} />
                      ) : <Ionicons color={colors.accent} name="car-sport" size={18} />}
                      <View style={styles.flex}>
                        <Text style={styles.vehicleTitle}>{vehicle.year} {vehicle.make} {vehicle.model}</Text>
                        <Text style={styles.cardMeta}>{vehicle.registration}{vehicle.is_primary ? ' · Primary vehicle' : ''}</Text>
                        <Pressable accessibilityRole="button" onPress={() => openQuickUpload({ customerId: selectedLookupCustomer.user_id, vehicleId: vehicle.id })} style={styles.inlineAction}><Text style={styles.inlineActionText}>Add to vehicle →</Text></Pressable>
                        <Pressable accessibilityRole="button" onPress={() => openQuickLibrary({ customerId: selectedLookupCustomer.user_id, vehicleId: vehicle.id })} style={styles.inlineAction}><Text style={styles.inlineActionText}>Vehicle records & customer notes →</Text></Pressable>
                      </View>
                    </View>
                  ))}
                </View>
                {selectedArchivedVehicles.length ? <>
                  <Text style={styles.groupLabel}>Archived vehicles · {selectedArchivedVehicles.length}</Text>
                  <Text style={styles.cardCopy}>Removed from the customer’s active garage. Vehicle details and saved PSI history remain available to staff here. These cars cannot be selected for new records or bookings.</Text>
                  <View style={styles.vehicleList}>
                    {selectedArchivedVehicles.map((vehicle) => (
                      <View key={vehicle.id} style={styles.lookupCustomerCard}>
                        <View style={styles.vehicleRow}>
                          <Ionicons color={colors.muted} name="car-sport-outline" size={18} />
                          <View style={styles.flex}>
                            <Text style={styles.vehicleTitle}>{vehicle.year} {vehicle.make} {vehicle.model}</Text>
                            <Text selectable style={styles.cardMeta}>{vehicle.registration} · Removed {vehicle.archived_at ? formatAustralianDateTime(vehicle.archived_at) : ''}</Text>
                          </View>
                        </View>
                        <PrimaryButton label={expandedArchivedVehicleId === vehicle.id ? 'Hide retained history' : 'View retained history'} variant="outline" onPress={() => setExpandedArchivedVehicleId(current => current === vehicle.id ? null : vehicle.id)} />
                        {expandedArchivedVehicleId === vehicle.id ? <StaffVehicleHistory key={vehicle.id} vehicleId={vehicle.id} previewMode={previewMode} /> : null}
                      </View>
                    ))}
                  </View>
                </> : null}
            {role === 'owner' ? <WorkspaceLink title="Performance+ access" icon="add-circle-outline" onPress={() => navigate('access', { customerId: selectedLookupCustomer.user_id })} /> : null}
          </> : <>
            {paramValue(params.customerId) ? <Text accessibilityRole="alert" style={styles.errorText}>That customer is no longer in the active list. Select a customer below.</Text> : null}
            <Field label="Find customer or vehicle"><FormInput value={customerSearch} onChangeText={value => { setCustomerSearch(value); setCustomerPage(0); }} placeholder="Name, email or registration" /></Field>
            <Text style={styles.cardCopy}>{filteredCustomerOptions.length} customer{filteredCustomerOptions.length === 1 ? '' : 's'}</Text>
            {filteredCustomerOptions.slice(customerPage * 8, customerPage * 8 + 8).map(option => {
              const vehicleCount = (vehiclesByCustomer.get(option.value) ?? []).length;
              const archivedCount = (archivedVehiclesByCustomer.get(option.value) ?? []).length;
              return <WorkspaceLink key={option.value} title={option.label} detail={`${option.sublabel} · ${vehicleCount} active${archivedCount ? ` · ${archivedCount} archived` : ''}`} icon="person-outline" onPress={() => navigate('customers', { customerId: option.value })} />;
            })}
            {filteredCustomerOptions.length === 0 ? <EmptyState>No customers match your search.</EmptyState> : null}
            <Pagination page={customerPage} total={filteredCustomerOptions.length} onChange={setCustomerPage} />
            {role === 'owner' ? <>
            <Text style={styles.groupLabel}>Manage accounts</Text>
            <WorkspaceLink title="Invite customer" icon="person-add-outline" onPress={() => navigate('invitations')} />
            <WorkspaceLink title="Workshop-only customers" detail={`${activeWorkshopContacts.length} awaiting account matching`} icon="git-merge-outline" onPress={() => navigate('workshop_customers')} />
            <WorkspaceLink title="History import requests" detail={`${snapshot.historyImports.filter(item => item.payment_status === 'paid').length} paid request${snapshot.historyImports.filter(item => item.payment_status === 'paid').length === 1 ? '' : 's'}`} icon="archive-outline" onPress={() => navigate('history_imports')} />
            <WorkspaceLink title="Account requests" detail={`${pendingDeletions.length} awaiting review`} icon="person-remove-outline" onPress={() => navigate('deletion')} />
            </> : null}
          </>}
        </> : null}

        {section === 'records' ? <>
          {recordTool === 'quick' ? recordCustomer && recordVehicle ? <StaffQuickUpload key={recordRouteKey}
            customer={recordCustomer} vehicle={recordVehicle} bookingId={paramValue(params.bookingId) || undefined}
            jobId={paramValue(params.jobId) || undefined} draftId={paramValue(params.draftId) || undefined}
            previewMode={previewMode} onDirtyChange={setRecordDirty} onBusyChange={setRecordBusy}
            onViewRecords={(id, view) => navigate('records', { ...recordVehicleTarget, jobId: id ?? '', recordView: view })} />
            : <EmptyState>Choose an active customer vehicle before adding files.</EmptyState>
            : recordTool === 'classic' ? <StaffRecordWorkflow key={recordRouteKey} previewMode={previewMode} snapshot={snapshot}
              customerId={paramValue(params.customerId)} vehicleId={paramValue(params.vehicleId)} onBackHandlerChange={registerRecordBack} onDirtyChange={setRecordDirty} onBusyChange={setRecordBusy} />
              : recordTool === 'history' && recordVehicle ? <StaffVehicleHistory key={recordVehicle.id} vehicleId={recordVehicle.id} previewMode={previewMode} />
                : <StaffQuickRecords key={recordRouteKey} snapshot={snapshot} target={recordVehicleTarget} initialView={recordView}
                  initialJobId={paramValue(params.jobId)} previewMode={previewMode}
                  onVehicle={openQuickLibrary} onUpload={openQuickUpload} onFullHistory={target => navigate('records', { ...target, tool: 'history' })}
                  onDraft={draft => navigate('records', { tool: 'quick', jobId: draft.job.id, draftId: draft.id, customerId: draft.job.customer_id, vehicleId: draft.job.vehicle_id })} />}
          {recordTool !== 'quick' && !recordHasSteps ? <>
            {recordTool !== 'classic' ? <WorkspaceLink title="All record tools" detail="Service, recommended work, dyno, invoices and files" icon="construct-outline" onPress={() => navigate('records', { ...recordVehicleTarget, tool: 'classic' })} /> : null}
            <WorkspaceLink title="Imports & drafts" icon="file-tray-outline" onPress={() => navigate('imports')} />
          </> : null}
        </> : null}
        {section === 'imports' ? <StaffVaultReview focusImportId={paramValue(params.importId)} initialTab={paramValue(params.importView)} onApproveAndInvite={openVerifiedCustomerInvitation} onRefresh={onRefresh} onDirtyChange={setImportDirty} onBusyChange={setImportBusy} owner={role === 'owner'} previewMode={previewMode} snapshot={snapshot} /> : null}
        {section === 'workshop_customers' ? <StaffWorkshopCustomers contacts={snapshot.workshopContacts} customerVehicles={snapshot.vehicles} customers={snapshot.customers} onInvite={openVerifiedCustomerInvitation} onRefresh={onRefresh} owner={role === 'owner'} workshopVehicles={snapshot.workshopVehicles} /> : null}
        {section === 'history_imports' ? <StaffHistoryImports customers={snapshot.customers} focusId={paramValue(params.historyImportId)} onRefresh={onRefresh} requests={snapshot.historyImports} vehicles={[...snapshot.vehicles, ...snapshot.archivedVehicles]} /> : null}
        {section === 'access' ? role === 'owner' ? <StaffPerformanceAccess previewMode={previewMode} snapshot={snapshot} customerId={paramValue(params.customerId)} onDirtyChange={setRecordDirty} onBusyChange={setRecordBusy} /> : <EmptyState>Owner access is required.</EmptyState> : null}
        {section === 'invitations' ? role === 'owner' ? <>
                  {role === 'owner' ? (
          <>
            <Text style={styles.cardCopy}>Send the customer an email with the iPhone and Android download links. They remain in Awaiting setup until they sign in and complete their PSI account.</Text>
            {activeWorkshopContacts.length ? <>
              <Text style={styles.groupLabel}>Select a workshop customer</Text>
              <Text style={styles.cardCopy}>Choose someone already saved in the workshop, including customers who do not have an app account yet. Their saved vehicle and workshop history will link automatically after account setup.</Text>
              {activeWorkshopContacts.map(contact => {
                const vehicles = snapshot.workshopVehicles.filter(vehicle => vehicle.workshop_contact_id === contact.id && vehicle.status === 'active');
                const detail = [contact.email || 'Email required', ...vehicles.map(vehicle => `${vehicle.registration} · ${vehicle.year} ${vehicle.make} ${vehicle.model}`)].join(' · ');
                return <WorkspaceLink key={contact.id} title={contact.display_name} detail={detail} icon={selectedInvitationContactId === contact.id ? 'checkmark-circle' : 'person-add-outline'} onPress={() => {
                  setSelectedInvitationContactId(contact.id);
                  setInvitationEmail(contact.email ?? '');
                  setInvitationError('');
                  setInvitationNotice('');
                }} />;
              })}
            </> : null}
            <View style={styles.invitationPanel}>
              {selectedInvitationContact ? <View style={styles.testFlightStep}>
                <Ionicons color={colors.accent} name="link-outline" size={22} />
                <View style={styles.flex}>
                  <Text style={styles.securityTitle}>Workshop history selected</Text>
                  <Text style={styles.securityCopy}>{selectedInvitationContact.display_name} · {selectedInvitationContact.email}</Text>
                </View>
              </View> : null}
              <Field error={invitationError} hint={REVIEW_ENVIRONMENT.enabled ? 'Demo only: demo1@example.invalid through demo5@example.invalid' : selectedInvitationContact ? 'This verified workshop email will receive the app invitation.' : 'Use the exact email the customer will use to sign in.'} label="Customer email">
                <FormInput
                  editable={!invitationBusy}
                  autoCapitalize="none"
                  autoComplete="email"
                  error={invitationError}
                  keyboardType="email-address"
                  maxLength={160}
                  onChangeText={(value) => {
                    setInvitationEmail(value);
                    if (selectedInvitationContact && value.trim().toLowerCase() !== selectedInvitationContact.email?.trim().toLowerCase()) setSelectedInvitationContactId('');
                    setInvitationError('');
                    setInvitationNotice('');
                  }}
                  placeholder="customer@example.com"
                  value={invitationEmail}
                />
              </Field>
              <PrimaryButton disabled={previewMode} label={previewMode ? 'Send app invitation · Preview only' : 'Send app invitation'} loading={invitationBusy} onPress={() => void approveCustomerAccess()} />
              {invitationNotice ? <Text accessibilityLiveRegion="polite" style={styles.invitationNotice}>{invitationNotice}</Text> : null}
            </View>
            <View style={styles.approvedAccountsPanel}>
              <Field label="Find invitation or account"><FormInput value={invitationSearch} onChangeText={value => { setInvitationSearch(value); setInvitationPage(0); }} placeholder="Name or email" /></Field>
              <Text style={styles.historyTitle}>Awaiting setup</Text>
              <Text style={styles.cardCopy}>These customers stay here until they sign in and complete their account. Email delivery is shown separately from account completion.</Text>
              {awaitingInvitations.map((invitation) => {
                const profileLabel = invitationCustomerLabel(invitation.email, snapshot.customers);
                return <View key={invitation.id} style={styles.invitationRow}>
                  <View style={styles.invitationDetails}>
                    <Text style={styles.invitationTitle}>{profileLabel}</Text>
                    {profileLabel !== invitation.email ? <Text style={styles.invitationEmail}>{invitation.email}</Text> : null}
                    <Text style={styles.invitationDate}>Invited {formatDateTime(invitation.invited_at)}</Text>
                  </View>
                  <Text style={styles.badge}>{invitation.email_delivery_status === 'sent' ? 'Email sent · Awaiting setup' : invitation.email_delivery_status === 'failed' ? 'Email failed · Retry' : 'Awaiting email'}</Text>
                </View>;
              })}
              {awaitingInvitations.length === 0 ? <Text style={styles.cardCopy}>No customers are awaiting account setup.</Text> : null}
              <Pressable
                accessibilityLabel={`${readyInvitations.length} completed customer accounts`}
                accessibilityRole="button"
                accessibilityState={{ expanded: invitationListOpen }}
                onPress={() => setInvitationListOpen((current) => !current)}
                style={({ pressed }) => [styles.historyHeading, pressed && styles.pressed]}
              >
                <View style={styles.flex}>
                  <Text style={styles.historyTitle}>Completed app accounts</Text>
                  <Text style={styles.historyMeta}>{readyInvitations.length} account{readyInvitations.length === 1 ? '' : 's'} · alphabetical</Text>
                </View>
                <Ionicons color={colors.accent} name={invitationListOpen ? 'chevron-up' : 'chevron-down'} size={22} />
              </Pressable>
              {invitationListOpen ? <>
              <Pagination page={invitationPage} total={readyInvitations.length} onChange={setInvitationPage} />
              {readyInvitations.slice(invitationPage * 8, invitationPage * 8 + 8).map((invitation) => {
                const profileLabel = invitationCustomerLabel(invitation.email, snapshot.customers);
                return (
                  <View key={invitation.id} style={styles.invitationRow}>
                    <View style={styles.invitationDetails}>
                      <Text style={styles.invitationTitle}>{profileLabel}</Text>
                      {profileLabel !== invitation.email ? <Text style={styles.invitationEmail}>{invitation.email}</Text> : null}
                      <Text style={styles.invitationDate}>Approved {formatDateTime(invitation.invited_at)}</Text>
                    </View>
                    <Text style={styles.badge}>Account ready</Text>
                  </View>
                );
              })}
              {readyInvitations.length === 0 ? <Text style={styles.cardCopy}>No completed accounts match.</Text> : null}
              </> : null}
            </View>
          </>
        ) : null}

        </> : <EmptyState>Owner access is required.</EmptyState> : null}
        {section === 'deletion' ? role === 'owner' ? <>
        <Text style={styles.cardCopy}>Review customer requests to close their accounts.</Text>
        <View style={styles.filterRow}>{(['pending', 'history'] as const).map(filter => <Pressable key={filter} accessibilityRole="button" accessibilityState={{ selected: deletionFilter === filter }} onPress={() => confirmLeaving(() => { setDeletionFilter(filter); setDeletionPage(0); setActiveDeletionId(''); })} style={[styles.filterButton, deletionFilter === filter && styles.filterSelected]}><Text style={styles.filterText}>{filter === 'pending' ? 'Awaiting review' : 'Completed'}</Text></Pressable>)}</View>
        {filteredDeletions.length === 0 ? <EmptyState>No account requests in this view.</EmptyState> : filteredDeletions.slice(deletionPage * 8, deletionPage * 8 + 8).map((request) => {
          const customer = snapshot.deletionCustomers.find((item) => item.user_id === request.user_id);
          const expanded = activeDeletionId === request.user_id;
          return <AccountDeletionRequestCard
            customer={customer}
            key={`${request.user_id}:${expanded ? 'open' : 'closed'}`}
            expanded={expanded}
            disabled={actionBusy || previewMode}
            onToggleExpanded={() => confirmLeaving(() => setActiveDeletionId(expanded ? '' : request.user_id))}
            onComplete={onRefresh}
            onDirtyChange={reportDeletionDirty}
            onBusyChange={reportDeletionBusy}
            owner={role === 'owner'}
            request={request}
          />;
        })}
        <Pagination page={deletionPage} total={filteredDeletions.length} onChange={page => confirmLeaving(() => { setDeletionPage(page); setActiveDeletionId(''); })} />

        </> : <EmptyState>Owner access is required.</EmptyState> : null}
        {section === 'events' ? previewMode ? <StaffEventsPreview onDirtyChange={setEventDirty} /> : <StaffEventsManager onDirtyChange={setEventDirty} onBusyChange={setEventBusy} /> : null}
        {section === 'car_sales' ? previewMode ? <EmptyState>Car sale publishing is disabled in the review preview.</EmptyState> : <StaffCarSalesManager onDirtyChange={setCarSaleDirty} onBusyChange={setCarSaleBusy} /> : null}

        {section === 'menu' ? <>
          <Text style={styles.groupLabel}>Customer updates</Text>
          {ASK_PSI_STAGE.privatePreviewEnabled ? <WorkspaceLink title="Messages" detail="Private customer conversations" icon="chatbubbles-outline" onPress={() => confirmLeaving(() => router.push('/staff-messages' as Href))} /> : null}
          <WorkspaceLink title="PSI events" detail="Upcoming events and customer announcements" icon="flag-outline" onPress={() => navigate('events')} />
          <WorkspaceLink title="Customer cars for sale" detail="Create listings and notify customers" icon="car-sport-outline" onPress={() => navigate('car_sales')} />
          {!previewMode && !REVIEW_ENVIRONMENT.enabled ? <WorkspaceLink title="PSI Rewards" detail="View loyalty cards and workshop credit" icon="gift-outline" onPress={() => router.push('/rewards-scan' as Href)} /> : null}
          <Text style={styles.groupLabel}>Workshop systems</Text>
          <WorkspaceLink title="Imports & drafts" detail="Review Xero invoices and record imports" icon="file-tray-outline" onPress={() => navigate('imports')} />
          <WorkspaceLink title="Connections" detail="Xero, payments, email and Calendar" icon="link-outline" onPress={() => navigate('connections')} />
          <WorkspaceLink title="Activity history" icon="time-outline" onPress={() => navigate('history')} />
          <Text style={styles.groupLabel}>Account</Text>
          <WorkspaceLink title="Settings" detail="Account and authenticator security" icon="settings-outline" onPress={() => navigate('settings')} />
          <WorkspaceLink title="Return to customer app" icon="phone-portrait-outline" onPress={() => confirmLeaving(() => router.replace('/'))} />
        </> : null}

        {section === 'connections' ? !connectionTool ? <>
          {role === 'owner' ? <WorkspaceLink title="Xero invoices" detail={REVIEW_ENVIRONMENT.enabled ? 'Unavailable in the demo' : 'Connection and organisation verification'} icon="receipt-outline" onPress={() => navigate('connections', { tool: 'xero' })} /> : null}
          <WorkspaceLink title="Email & Calendar" detail={`${waitingIntegrationJobs.length} waiting delivery jobs`} icon="calendar-outline" onPress={() => navigate('connections', { tool: 'calendar' })} />
          <WorkspaceLink title="Payments" detail="Booking deposits and invoice syncing" icon="card-outline" onPress={() => navigate('connections', { tool: 'payments' })} />
          <WorkspaceLink title="Workshop PC uploads" detail="Verified folders for photos and dyno PDFs" icon="desktop-outline" onPress={() => navigate('connections', { tool: 'uploads' })} />
        </> : connectionTool === 'xero' ? previewMode ? <PreviewNotice title="Xero invoices">Connect the workshop organisation, then check the customer, vehicle and job before importing an invoice. Live connections are available only in the private portal.</PreviewNotice> : role === 'owner' && !REVIEW_ENVIRONMENT.enabled ? <StaffXeroConnection /> : <EmptyState>Xero setup is available to the owner in the live portal.</EmptyState> : connectionTool === 'calendar' ? <>
        <View style={styles.integrationControls}>
          <View style={styles.queueStatusRow}>
            <Ionicons color={waitingIntegrationJobs.length ? colors.danger : colors.success} name={waitingIntegrationJobs.length ? 'alert-circle' : 'checkmark-circle'} size={22} />
            <View style={styles.flex}>
              <Text style={styles.securityTitle}>{waitingIntegrationJobs.length ? `${waitingIntegrationJobs.length} job${waitingIntegrationJobs.length === 1 ? '' : 's'} need attention` : 'No waiting deliveries in this snapshot'}</Text>
              <Text style={styles.securityCopy}>{REVIEW_ENVIRONMENT.enabled ? 'External email and Calendar delivery are deliberately disabled. Queue entries demonstrate the workflow without contacting anyone or creating appointments.' : 'Confirmed bookings can create email and Calendar jobs. Processing checks the current connection status.'}</Text>
            </View>
          </View>
          <PrimaryButton disabled={previewMode} label={previewMode ? 'Check Email & Calendar · Preview only' : 'Check Email & Calendar'} loading={integrationBusy} onPress={() => void processIntegrationQueue()} variant="outline" />
          {integrationResult ? (
            <View accessibilityLiveRegion="polite" style={styles.integrationSuccess}>
              <Ionicons color={colors.success} name="checkmark-circle" size={20} />
              <View style={styles.flex}>
                <Text style={styles.integrationSuccessTitle}>Queue check complete</Text>
                <Text style={styles.integrationSuccessCopy}>{REVIEW_ENVIRONMENT.enabled ? 'Sandbox queue checked. No emails were sent and no Calendar events were created. External delivery remains disabled.' : `${integrationResult.processed === 0 ? 'No waiting jobs were found.' : `${integrationResult.processed} waiting job${integrationResult.processed === 1 ? '' : 's'} checked.`} Email ${integrationResult.providerHealth?.email === 'configured' ? 'configured' : 'needs configuration'} · Calendar ${integrationResult.providerHealth?.calendar === 'verified' ? 'verified live' : integrationResult.providerHealth?.calendar === 'unavailable' ? 'needs reconnection' : 'needs configuration'}.`}</Text>
              </View>
            </View>
          ) : null}
          {integrationResult?.processed ? <PrimaryButton label="Refresh portal records" onPress={onRefresh} /> : null}
          {integrationError ? <Text accessibilityRole="alert" style={styles.integrationError}>{integrationError}</Text> : null}
        </View>
        {waitingIntegrationJobs.slice(0, 8).map((job) => (
          <View key={job.id} style={styles.card}>
            <View style={styles.cardHeading}>
              <Text style={styles.cardTitle}>{INTEGRATION_JOB_LABELS[job.job_kind]}</Text>
              <Text style={styles.badge}>{humanize(job.status)}</Text>
            </View>
            <Text style={styles.cardMeta}>Booking · {job.booking_request_id.slice(0, 8).toUpperCase()}</Text>
            <Text style={styles.cardCopy}>Queued {formatDateTime(job.created_at)} · Attempts {job.attempt_count}</Text>
            {job.last_error_code ? <Text style={styles.integrationError}>Provider status · {humanize(job.last_error_code)}</Text> : null}
            {job.provider_reference ? <Text style={styles.contextLine}>Provider reference recorded</Text> : null}
          </View>
        ))}
        {waitingIntegrationJobs.length > 8 ? <Text style={styles.cardCopy}>Showing the first 8 of {waitingIntegrationJobs.length} waiting deliveries.</Text> : null}

        {completedIntegrationJobs.length ? (
          <View style={styles.historyPanel}>
            <Pressable accessibilityRole="button" onPress={() => setIntegrationHistoryOpen((current) => !current)} style={({ pressed }) => [styles.historyHeading, pressed && styles.pressed]}>
              <View style={styles.flex}>
                <Text style={styles.historyTitle}>Completed delivery history</Text>
                <Text style={styles.historyMeta}>{completedIntegrationJobs.length} recorded job{completedIntegrationJobs.length === 1 ? '' : 's'}</Text>
              </View>
              <Ionicons color={colors.accent} name={integrationHistoryOpen ? 'chevron-up' : 'chevron-down'} size={22} />
            </Pressable>
            {integrationHistoryOpen ? (
              <>
                <HistoryDropdown label="Month and year" onChange={setIntegrationPeriod} options={integrationPeriods} value={selectedIntegrationPeriod} />
                {visibleIntegrationHistory.map((job) => (
                  <View key={job.id} style={styles.compactHistoryRow}>
                    <Ionicons color={job.status === 'succeeded' ? colors.success : colors.muted} name={job.status === 'succeeded' ? 'checkmark-circle' : 'remove-circle-outline'} size={18} />
                    <View style={styles.flex}>
                      <Text style={styles.auditTitle}>{INTEGRATION_JOB_LABELS[job.job_kind]}</Text>
                      <Text style={styles.contextLine}>{humanize(job.status)} · {formatDateTime(job.completed_at ?? job.created_at)}</Text>
                    </View>
                  </View>
                ))}
              </>
            ) : null}
          </View>
        ) : null}

        </> : connectionTool === 'payments' ? <View style={styles.settingsCard}>
          <Text style={styles.cardTitle}>Booking deposits</Text>
          <Text style={styles.cardCopy}>Card and eligible Apple Pay or Google Pay deposits use Stripe checkout. Stripe confirms their paid status automatically.</Text>
          <Text style={styles.cardCopy}>Bank transfer deposits need PSI verification after the payment reaches the bank account.</Text>
          <Text style={styles.cardCopy}>Manage automatic invoice credits and Stripe fee syncing in the Xero connection controls. Deposits wait until the booking invoice is verified.</Text>
          <WorkspaceLink title="Open bookings" icon="calendar-outline" onPress={() => navigate('bookings')} />
          {role === 'owner' ? <WorkspaceLink title="Xero deposit syncing" icon="receipt-outline" onPress={() => navigate('connections', { tool: 'xero' })} /> : null}
        </View> : <View style={styles.settingsCard}>
          <Text style={styles.cardTitle}>Workshop PC uploads</Text>
          <Text style={styles.cardCopy}>Prepare a separate folder for each PSI job. Photos and dyno PDFs must be linked to a verified customer, vehicle and job.</Text>
          <Text style={styles.cardCopy}>The PC importer is being prepared for installation. Daily unattended uploads have not been activated.</Text>
          <WorkspaceLink title="Add files manually" icon="cloud-upload-outline" onPress={() => navigate('records', { tool: 'classic' })} />
          <WorkspaceLink title="Review imports" icon="file-tray-outline" onPress={() => navigate('imports')} />
        </View> : null}

        {section === 'history' ? <>
          <Field label="Find activity"><FormInput value={auditSearch} onChangeText={v => { setAuditSearch(v); setAuditPage(0); }} placeholder="Vehicles, records or staff" /></Field>
                  {snapshot.auditEvents.length === 0 ? <EmptyState>No audit events are currently shown.</EmptyState> : (
          <View style={styles.historyPanel}>
            <HistoryDropdown label="Month and year" onChange={(value) => { setAuditPeriod(value); setAuditPage(0); }} options={auditPeriods} value={selectedAuditPeriod} />
            <Text style={styles.historyMeta}>{filteredAuditEvents.length} matching entries in the loaded history</Text>
            <Pagination page={auditPage} total={filteredAuditEvents.length} onChange={setAuditPage} />
            {visibleAuditEvents.map((event) => (
              <View key={event.id} style={styles.auditRow}>
                <Ionicons color={event.actor_kind === 'staff' ? colors.accent : colors.muted} name={event.actor_kind === 'staff' ? 'shield-checkmark' : event.actor_kind === 'customer' ? 'person' : 'cog'} size={18} />
                <View style={styles.flex}>
                  <Text style={styles.auditTitle}>{humanize(event.table_name)} · {humanize(event.action)}</Text>
                  <Text style={styles.contextLine}>{humanize(event.actor_kind)} · {formatDateTime(event.occurred_at)}</Text>
                </View>
              </View>
            ))}
          </View>
        )}

          <Text style={styles.cardCopy}>Recent activity from the loaded portal snapshot. Use the month filter to narrow the list.</Text>
        </> : null}

        {section === 'settings' ? <>
          <View style={styles.settingsCard}>
            <Text style={styles.cardTitle}>{previewMode || REVIEW_ENVIRONMENT.enabled ? 'Demo workspace' : 'Verified workshop access'}</Text>
            <Text style={styles.cardCopy}>{previewMode || REVIEW_ENVIRONMENT.enabled ? 'Fictional accounts and records. Publishing, contacts and external connections are disabled.' : 'Customer records and publishing remain protected by staff authentication and vehicle ownership checks.'}</Text>
          </View>
                  {!previewMode && !REVIEW_ENVIRONMENT.enabled ? <View style={styles.securityManagement}>
          <View style={styles.securityManagementHeading}>
            <View style={styles.flex}>
              <Text style={styles.securityTitle}>Authenticator security</Text>
              <Text style={styles.securityCopy}>{verifiedTotpFactors.length} verified authenticator{verifiedTotpFactors.length === 1 ? '' : 's'} connected.</Text>
            </View>
            <Ionicons color={colors.accent} name="key" size={22} />
          </View>
          {verifiedTotpFactors.length === 1 ? <Text style={styles.securityWarning}>Add a backup authenticator before replacing or retiring this device.</Text> : null}
          <PrimaryButton label="Manage authenticators" onPress={() => router.push('/staff-security')} variant="outline" />
        </View> : null}

          <WorkspaceLink title="My account" icon="person-circle-outline" onPress={() => confirmLeaving(() => router.push('/account'))} />
          <WorkspaceLink title="Return to customer app" icon="phone-portrait-outline" onPress={() => confirmLeaving(() => router.replace('/'))} />
        </> : null}
      </ScrollView>
      </KeyboardAvoidingView>
      {discardDialog}
    </SafeAreaView>
  );
}

function paramValue(value: string | string[] | undefined) { return Array.isArray(value) ? value[0] ?? '' : value ?? ''; }

function matchesSearch(value: string, query: string) {
  const normalize = (text: string) => text.toLocaleLowerCase('en-AU').replace(/[^\p{L}\p{N}]/gu, '');
  return normalize(value).includes(normalize(query));
}

function WorkspaceLink({ title, detail, icon, onPress }: { title: string; detail?: string; icon: ComponentProps<typeof Ionicons>['name']; onPress: () => void }) {
  const { largeText } = useResponsiveLayout();
  return <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => [styles.workspaceLink, largeText && styles.linkStacked, pressed && styles.pressed]}>
    <View style={styles.linkIcon}><Ionicons name={icon} color={colors.accent} size={24} /></View>
    <View style={largeText ? styles.stackedCopy : styles.flex}><Text style={styles.linkTitle}>{title}</Text>{detail ? <Text style={styles.linkDetail}>{detail}</Text> : null}</View>
    {!largeText ? <Ionicons name="chevron-forward" color={colors.accent} size={18} /> : null}
  </Pressable>;
}

function BookingQueueCard({ booking, customer, vehicle, view, held, archiveStartedAt, onPress }: {
  booking: StaffPortalSnapshot['bookings'][number];
  customer: string;
  vehicle: string;
  view: StaffBookingView;
  held: boolean;
  archiveStartedAt: string | null;
  onPress: () => void;
}) {
  const date = booking.approved_date ? `Workshop ${formatDate(booking.approved_date)}` : booking.preferred_date ? `Requested ${formatDate(booking.preferred_date)}` : 'Flexible date';
  const actionedAt = view === 'actioned' && booking.reviewed_at ? `Actioned by PSI · ${formatAustralianDateTime(booking.reviewed_at)}` : null;
  const archiveLeavesAt = view === 'archive' && archiveStartedAt ? `Leaves portal view ${formatAustralianDateTime(new Date(Date.parse(archiveStartedAt) + 30 * 24 * 60 * 60 * 1000).toISOString())}` : null;
  const actionLabel = view === 'needs' ? 'Review request' : view === 'archive' ? 'View record' : 'Open booking';
  return <Pressable accessibilityRole="button" accessibilityLabel={`${customer}, ${BOOKING_STATUS_LABELS[booking.state]}, ${actionLabel}`} onPress={onPress} style={({ pressed }) => [styles.bookingQueueCard, pressed && styles.pressed]}>
    <View style={styles.cardHeading}>
      <Text style={styles.bookingQueueCustomer}>{customer}</Text>
      <Text style={styles.bookingQueueStatus}>{BOOKING_STATUS_LABELS[booking.state]}</Text>
    </View>
    <Text style={styles.bookingQueueService}>{booking.booking_type === 'diagnostics' ? 'Diagnostics & Repairs' : booking.booking_type === 'dyno' ? 'Dyno tuning' : 'Service & report'}</Text>
    <Text style={styles.bookingQueueMeta}>{vehicle} · {date}</Text>
    {actionedAt ? <Text style={styles.bookingQueueMeta}>{actionedAt}</Text> : null}
    {archiveLeavesAt ? <Text style={styles.bookingQueueMeta}>{archiveLeavesAt}</Text> : null}
    <View style={styles.bookingQueueFooter}>
      <Text style={styles.bookingQueueNext}>Next: {bookingNextStep(booking, held)}</Text>
      <Ionicons name="chevron-forward" color={colors.accent} size={18} />
    </View>
    <Text style={styles.bookingQueueAction}>{actionLabel}</Text>
  </Pressable>;
}

function DashboardMetric({ label, value, onPress }: { label: string; value: number; onPress: () => void }) {
  const { largeText } = useResponsiveLayout();
  return <Pressable accessibilityRole="button" accessibilityLabel={`${value} ${label}`} style={[styles.dashboardMetric, largeText && styles.metricStacked]} onPress={onPress}><Text style={styles.dashboardValue}>{value}</Text><Text style={styles.linkDetail}>{label}</Text></Pressable>;
}

function PortalAlertSummary({ customerCount, onPress, statusLabel, staffCount }: { customerCount: number; onPress: () => void; statusLabel: string; staffCount: number }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`Workshop inbox. Workshop: ${staffCount} unread. My account: ${customerCount} unread.`} onPress={onPress} style={({ pressed }) => [styles.alertSummary, pressed && styles.pressed]}>
    <View style={styles.alertSummaryIcon}><Ionicons color={colors.accent} name="notifications-outline" size={22} /></View>
    <View style={styles.flex}>
      <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.4} minimumFontScale={0.78} numberOfLines={1} style={styles.alertSummaryTitle}>Workshop</Text>
      <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.4} minimumFontScale={0.78} numberOfLines={1} style={styles.alertSummaryTitle}>inbox</Text>
      <Text style={styles.linkDetail}>{statusLabel}</Text>
    </View>
    <View style={styles.alertSummaryCounts}><AlertCountBadge color="#2D9CDB" label="Workshop" value={staffCount} compact /><AlertCountBadge color="#D92D20" label="My account" value={customerCount} compact /></View>
    <Ionicons color={colors.accent} name="chevron-forward" size={19} />
  </Pressable>;
}

function AlertCountBadge({ color, compact = false, label, value }: { color: string; compact?: boolean; label: string; value: number }) {
  return <View accessibilityLabel={`${value} unread ${label} alerts`} style={[styles.alertCountBadge, compact && styles.alertCountBadgeCompact, { borderColor: color }]}><View style={[styles.alertCountDot, { backgroundColor: color }]} /><Text numberOfLines={1} ellipsizeMode="tail" style={[styles.alertCountText, styles.alertCountName]}>{label}</Text><Text style={styles.alertCountText}>{value}</Text></View>;
}

function PortalAlertRow({ color, event, onPress }: { color: string; event: (ReturnType<typeof useNotifications>)['events'][number]; onPress: () => void }) {
  const destination = notificationDestination(event);
  return <Pressable accessibilityHint={destination.label} accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.portalAlertRow, { borderLeftColor: color }, pressed && styles.pressed]}><View style={styles.flex}><Text style={styles.portalAlertTitle}>{event.title}</Text><Text numberOfLines={2} style={styles.cardCopy}>{event.body}</Text><Text style={[styles.cardMeta, { color }]}>{destination.label}</Text><Text style={styles.cardMeta}>{formatAustralianDateTime(event.created_at, true)}</Text></View><Ionicons color={color} name="chevron-forward" size={18} /></Pressable>;
}

function ContactAction({ icon, label, onPress, disabled = false }: { icon: ComponentProps<typeof Ionicons>['name']; label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={disabled ? `${label} · Preview only` : label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.contactAction, disabled && styles.contactDisabled, pressed && styles.pressed]}><Ionicons color={colors.accent} name={icon} size={18} /><Text style={styles.contactActionText}>{icon === 'mail-outline' ? 'Email' : label}</Text></Pressable>;
}

function PreviewNotice({ title, children }: { title: string; children: string }) {
  return <View style={styles.previewNotice}><Ionicons name="information-circle-outline" color={colors.accent} size={22} /><View style={styles.flex}><Text style={styles.cardTitle}>{title}</Text><Text style={styles.cardCopy}>{children}</Text></View></View>;
}

function Pagination({ page, pageSize = 8, total, onChange }: { page: number; pageSize?: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.ceil(total / pageSize);
  if (pages < 2) return null;
  return <View style={styles.pagination}>
    <Pressable accessibilityRole="button" accessibilityLabel="Previous page" disabled={page === 0} onPress={() => onChange(page - 1)} style={[styles.pageControl, page === 0 && styles.disabled]}><Ionicons name="chevron-back" color={colors.accent} size={23} /></Pressable>
    <Text style={styles.cardCopy}>Page {page + 1} of {pages}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel="Next page" disabled={page + 1 >= pages} onPress={() => onChange(page + 1)} style={[styles.pageControl, page + 1 >= pages && styles.disabled]}><Ionicons name="chevron-forward" color={colors.accent} size={23} /></Pressable>
  </View>;
}

function AccountDeletionRequestCard({
  customer,
  expanded,
  disabled,
  onToggleExpanded,
  onComplete,
  onDirtyChange,
  onBusyChange,
  owner,
  request,
}: {
  customer: StaffPortalSnapshot['deletionCustomers'][number] | undefined;
  expanded: boolean;
  disabled: boolean;
  onToggleExpanded: () => void;
  onComplete: () => void;
  onDirtyChange: (id: string, dirty: boolean) => void;
  onBusyChange: (id: string, busy: boolean) => void;
  owner: boolean;
  request: StaffPortalSnapshot['accountDeletionRequests'][number];
}) {
  const [busy, setBusy] = useState(false);
  const [confirmationEmail, setConfirmationEmail] = useState('');
  const [error, setError] = useState('');
  const [retentionConfirmed, setRetentionConfirmed] = useState(false);
  const [staffNote, setStaffNote] = useState('');
  const customerEmail = customer?.email ?? '';
  const dirty = Boolean(confirmationEmail.trim() || staffNote.trim() || retentionConfirmed);
  useEffect(() => { onDirtyChange(request.user_id, dirty); }, [dirty, onDirtyChange, request.user_id]);
  useEffect(() => { onBusyChange(request.user_id, busy); }, [busy, onBusyChange, request.user_id]);
  useEffect(() => () => { onDirtyChange(request.user_id, false); onBusyChange(request.user_id, false); }, [onDirtyChange, onBusyChange, request.user_id]);

  const completeDeletion = async () => {
    if (busy) return;
    if (!customerEmail || confirmationEmail.trim().toLowerCase() !== customerEmail.toLowerCase()) {
      setError('Type the customer email exactly as shown before continuing.');
      return;
    }
    if (!retentionConfirmed) {
      setError('Confirm the retention review before permanently deleting this account.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await completeCustomerAccountDeletion({
        confirmationEmail,
        retentionReviewConfirmed: retentionConfirmed,
        staffNote,
        userId: request.user_id,
      });
      Alert.alert(
        'Account deleted',
        result.auditWarning
          ? 'Customer access and private data were removed. The completion audit needs a technical follow-up.'
          : 'Customer access and private data were removed. Send the customer a completion confirmation.',
      );
      onComplete();
    } catch (deletionError) {
      setError(accountDeletionErrorMessage(deletionError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.cardHeading}>
        <Text style={styles.cardTitle}>{customerName(customer)}</Text>
        <Text style={styles.badge}>{humanize(request.status)}</Text>
      </View>
      <Text style={styles.cardCopy}>{customerEmail || 'Customer profile is locked for deletion review'}</Text>
      <Text style={styles.cardMeta}>Requested {formatDateTime(request.requested_at)} · Target completion within 30 days</Text>
      <Text style={styles.contextLine}>Review retained workshop, taxation, dispute and legal records before removing active customer data.</Text>
      {owner && customerEmail ? (
        expanded ? (
          <View style={styles.deletionPanel}>
            <View style={styles.deletionWarning}>
              <Ionicons color={colors.danger} name="warning" size={20} />
              <Text style={styles.deletionWarningText}>Permanent action. This removes private uploads, customer app records and sign-in access. It cannot be undone.</Text>
            </View>
            <Pressable
              accessibilityLabel="Retention review completed"
              accessibilityRole="checkbox"
              accessibilityState={{ checked: retentionConfirmed }}
              disabled={busy}
              onPress={() => {
                setRetentionConfirmed((current) => !current);
                setError('');
              }}
              style={styles.deletionCheck}
            >
              <Ionicons color={retentionConfirmed ? colors.accent : colors.muted} name={retentionConfirmed ? 'checkbox' : 'square-outline'} size={24} />
              <Text style={styles.deletionCheckText}>I have retained, exported or de-identified only the records PSI is required to keep.</Text>
            </Pressable>
            <Field hint={`Type ${customerEmail} exactly`} label="Confirm customer email">
              <FormInput
                editable={!busy}
                autoCapitalize="none"
                autoComplete="off"
                keyboardType="email-address"
                maxLength={160}
                onChangeText={(value) => {
                  setConfirmationEmail(value);
                  setError('');
                }}
                placeholder={customerEmail}
                value={confirmationEmail}
              />
            </Field>
            <Field hint="Optional non-sensitive completion note · maximum 500 characters" label="Staff note">
              <FormInput
                editable={!busy}
                maxLength={500}
                multiline
                numberOfLines={3}
                onChangeText={setStaffNote}
                placeholder="Retention review completed and customer identity verified"
                textAlignVertical="top"
                value={staffNote}
              />
            </Field>
            {error ? <Text accessibilityRole="alert" style={styles.deletionError}>{error}</Text> : null}
            <PrimaryButton label="Permanently delete account" loading={busy} onPress={() => void completeDeletion()} />
            <PrimaryButton disabled={busy} label="Cancel" onPress={onToggleExpanded} variant="outline" />
          </View>
        ) : <PrimaryButton disabled={disabled} label={request.status === 'in_review' ? 'Resume protected deletion' : 'Review and delete account'} onPress={onToggleExpanded} variant="outline" />
      ) : null}
    </View>
  );
}

function EmptyState({ children }: { children: string }) {
  return <View style={styles.empty}><Text style={styles.emptyText}>{children}</Text></View>;
}

function HistoryDropdown({ label, onChange, options, value }: { label: string; onChange: (value: string) => void; options: HistoryPeriod[]; value: string }) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? options[0];
  if (!selected) return null;
  return (
    <>
      <Pressable accessibilityLabel={`${label}: ${selected.label}`} accessibilityRole="button" onPress={() => setOpen(true)} style={({ pressed }) => [styles.historySelect, pressed && styles.pressed]}>
        <View style={styles.flex}>
          <Text style={styles.historySelectLabel}>{label}</Text>
          <Text style={styles.historySelectValue}>{selected.label}</Text>
        </View>
        <Ionicons color={colors.accent} name="chevron-down" size={20} />
      </Pressable>
      <StaffModal animationType="fade" onRequestClose={() => setOpen(false)} transparent visible={open}>
        <View style={styles.modalBackdrop}>
          <View accessibilityViewIsModal style={styles.modalCard}>
            <View style={styles.modalHeading}>
              <Text style={styles.modalTitle}>Choose month and year</Text>
              <Pressable accessibilityLabel="Close month and year menu" accessibilityRole="button" onPress={() => setOpen(false)} style={styles.modalClose}>
                <Ionicons color={colors.white} name="close" size={22} />
              </Pressable>
            </View>
            <ScrollView style={styles.modalOptions}>
              {options.map((option) => {
                const isSelected = option.value === value;
                return (
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: isSelected }} key={option.value} onPress={() => { onChange(option.value); setOpen(false); }} style={({ pressed }) => [styles.modalOption, isSelected && styles.modalOptionSelected, pressed && styles.pressed]}>
                    <Text style={[styles.modalOptionText, isSelected && styles.modalOptionTextSelected]}>{option.label}</Text>
                    {isSelected ? <Ionicons color={colors.ink} name="checkmark" size={20} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </StaffModal>
    </>
  );
}

function historyPeriods(values: string[]): HistoryPeriod[] {
  const unique = [...new Set(values.filter(Boolean).map(historyPeriodValue))].sort((a, b) => b.localeCompare(a));
  return unique.map((value) => ({ value, label: historyPeriodLabel(value) }));
}

function resolveHistoryPeriod(selected: string, options: HistoryPeriod[]) {
  return options.some((option) => option.value === selected) ? selected : options[0]?.value ?? '';
}

function historyPeriodValue(value: string) {
  const parts = new Intl.DateTimeFormat('en-AU', { month: '2-digit', timeZone: 'Australia/Melbourne', year: 'numeric' }).formatToParts(new Date(value));
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${year}-${month}`;
}

function historyPeriodLabel(value: string) {
  const [year, month] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric' }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function customerName(customer: StaffPortalSnapshot['customers'][number] | undefined) {
  if (!customer) return 'Customer record unavailable';
  return [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email;
}

function invitationCustomerLabel(email: string, customers: StaffPortalSnapshot['customers']) {
  const customer = customers.find((item) => item.email.toLocaleLowerCase('en-AU') === email.toLocaleLowerCase('en-AU'));
  return customer ? customerName(customer) : email;
}

function customerInitials(customer: StaffPortalSnapshot['customers'][number]) {
  const initials = [customer.first_name, customer.last_name]
    .filter(Boolean)
    .map((value) => value?.charAt(0) ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return initials || customer.email.charAt(0).toUpperCase();
}

function formatDate(value: string) {
  return formatAustralianDate(value, value);
}

function formatDateTime(value: string) {
  return formatAustralianDateTime(value);
}

function bookingContextLines(context: Record<string, unknown>) {
  const lines: string[] = [];
  if (typeof context.arrivalArrangement === 'string') lines.push(`Arrival · ${humanize(context.arrivalArrangement)}`);
  if (context.afterHoursCollection === true) lines.push('Collection · After-hours requested');
  if (context.notifyEarlierAvailability === true) lines.push('Earlier opening · Customer asked PSI to make contact');
  if (context.serviceReminderConsent === true) lines.push('Future service reminders · Customer opted in');
  if (typeof context.vehiclePowertrain === 'string' && context.vehiclePowertrain.trim()) lines.push(`Vehicle powertrain · ${humanize(context.vehiclePowertrain)}`);
  if (Array.isArray(context.serviceSelections)) {
    const selections = context.serviceSelections.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    if (selections.length > 0) lines.push(`Requested services · ${selections.map(humanize).join(' · ')}`);
  }
  lines.push(...diagnosticsSummary(context.diagnosticsDetails).map(item => `${item.label} Â· ${item.value}`));
  if (typeof context.setupConfidence === 'string') lines.push(`Dyno setup · ${humanize(context.setupConfidence)}`);
  if (context.tuningDetails && typeof context.tuningDetails === 'object' && !Array.isArray(context.tuningDetails)) {
    Object.entries(context.tuningDetails as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .slice(0, 10)
      .forEach(([key, value]) => lines.push(`${humanize(key)} · ${humanize(value as string)}`));
  }
  return lines;
}

function humanize(value: string) {
  return value
    .replace(/([a-z])([A-Z])/gu, '$1 $2')
    .replace(/_/gu, ' ')
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

async function openCustomerEmail(email: string, bookingId: string, enquiry: string | null) {
  const subject = encodeURIComponent(`PSI booking ${bookingId.slice(0, 8).toUpperCase()}`);
  const body = encodeURIComponent(`Hi,\n\nThanks for your PSI enquiry${enquiry ? ` about: ${enquiry}` : ''}.\n\n`);
  await Linking.openURL(`mailto:${email}?subject=${subject}&body=${body}`);
}

function portalNotificationError(error: unknown) {
  const detail = error instanceof Error ? error.message : '';
  if (detail.includes('NATIVE_DEVICE_REQUIRED')) return 'Open the installed PSI app on iPhone or Android to enable banners, sounds and badges.';
  if (detail.includes('PERMISSION_DENIED')) return 'Notification permission is off. Enable PSI notifications in this phone’s Settings, then try again.';
  return 'This phone could not be registered yet. Check the internet connection and try again.';
}

const styles = StyleSheet.create({
  workspaceHeader: { borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 8, backgroundColor: colors.ink },
  headerIdentity: { alignSelf: 'center', width: '100%', maxWidth: 880, flexDirection: 'row', alignItems: 'center', gap: 10 },
  workspaceBrand: { color: colors.white, fontSize: 18, fontWeight: '900' },
  workspaceStatus: { color: colors.accent, fontSize: 11, fontWeight: '700' },
  headerButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  headerAvatar: { width: 34, height: 34, borderRadius: 17 },
  workspaceContent: { alignSelf: 'center', width: '100%', maxWidth: 880, paddingVertical: 18, paddingBottom: 36, gap: 12 },
  pageHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pageTitle: { color: colors.white, fontSize: 23, fontWeight: '800', flex: 1, minWidth: 0 },
  pageBack: { minHeight: 44, width: 36, alignItems: 'center', justifyContent: 'center' },
  groupLabel: { color: colors.silver, fontSize: 13, fontWeight: '800', marginTop: 8 },
  workspaceLink: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, backgroundColor: colors.panel, padding: 14, minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 12 },
  linkIcon: { backgroundColor: colors.inkSoft, width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  linkTitle: { color: colors.white, fontSize: 16, fontWeight: '800' },
  linkStacked: { flexDirection: 'column', alignItems: 'flex-start' },
  stackedCopy: { width: '100%' },
  metricStacked: { flexBasis: '100%' },
  linkDetail: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 3 },
  dashboardMetrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  dashboardMetric: { flex: 1, minWidth: 120, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.panel, borderRadius: 12, padding: 14, gap: 2 },
  dashboardValue: { color: colors.accent, fontSize: 26, fontWeight: '900' },
  alertSummary: { ...portalFrame, alignItems: 'center', backgroundColor: colors.panel, flexDirection: 'row', gap: spacing.sm, minHeight: 72, padding: spacing.md },
  alertSummaryIcon: { alignItems: 'center', backgroundColor: colors.inkSoft, borderRadius: 20, height: 40, justifyContent: 'center', width: 40 },
  alertSummaryTitle: { color: colors.white, fontSize: 17, fontWeight: '700', lineHeight: 20 },
  alertSummaryCounts: { alignItems: 'flex-end', gap: 5, maxWidth: '42%' },
  alertLegend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  alertCountBadge: { alignItems: 'center', backgroundColor: colors.panel, borderWidth: 1, borderRadius: 18, flexDirection: 'row', gap: 7, maxWidth: '100%', minHeight: 38, paddingHorizontal: 12 },
  alertCountBadgeCompact: { minHeight: 25, paddingHorizontal: 7 },
  alertCountDot: { borderRadius: 5, flexShrink: 0, height: 9, width: 9 },
  alertCountText: { color: colors.white, fontSize: 11, fontWeight: '800' },
  alertCountName: { flexShrink: 1 },
  alertInboxTab: { maxWidth: '100%' },
  notificationSetup: { ...portalFrame, alignItems: 'flex-start', backgroundColor: colors.inkSoft, borderLeftColor: colors.accent, borderLeftWidth: 3, flexDirection: 'row', gap: spacing.md, padding: spacing.md },
  notificationSetupReady: { borderLeftColor: colors.success },
  sectionHeadingRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  previewNotice: { backgroundColor: colors.inkSoft, borderRadius: 10, flexDirection: 'row', gap: 12, padding: 16, marginTop: 14 },
  portalAlertRow: { ...portalFrame, alignItems: 'center', backgroundColor: colors.panel, borderLeftWidth: 4, flexDirection: 'row', gap: spacing.sm, padding: spacing.md },
  portalAlertTitle: { color: colors.white, fontSize: 14, fontWeight: '800' },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filterButton: { minHeight: 44, paddingVertical: 10, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.line, borderRadius: 8 },
  filterSelected: { borderColor: colors.accent, backgroundColor: colors.panelRaised },
  filterText: { color: colors.white, fontSize: 13, fontWeight: '700' },
  bookingQueueTab: { flexGrow: 1, minWidth: 145, alignItems: 'center' },
  bookingQueueCard: { ...portalFrame, backgroundColor: colors.panel, padding: spacing.md, gap: 4 },
  bookingQueueCustomer: { color: colors.white, flex: 1, fontSize: 17, fontWeight: '800' },
  bookingQueueStatus: { color: colors.accent, fontSize: 11, fontWeight: '800', textAlign: 'right' },
  bookingQueueService: { color: colors.white, fontSize: 15, fontWeight: '800' },
  bookingQueueMeta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  bookingQueueFooter: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', gap: 8, marginTop: spacing.sm, paddingTop: spacing.sm },
  bookingQueueNext: { color: colors.silver, flex: 1, fontSize: 12, lineHeight: 18 },
  bookingQueueAction: { color: colors.accent, fontSize: 12, fontWeight: '800', marginTop: 4 },
  detailTab: { flex: 1, minWidth: 100, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pageControl: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line, borderRadius: 8 },
  disabled: { opacity: 0.35 },
  inlineAction: { paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  inlineActionText: { color: colors.accent, fontSize: 13, fontWeight: '800' },
  disclosure: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44, gap: 10 },
  detailStack: { gap: 6, paddingBottom: 12 },
  settingsCard: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 16, gap: 12 },

  screen: { flex: 1, backgroundColor: colors.ink },
  flex: { flex: 1, minWidth: 0 },
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingVertical: spacing.xxl },
  stateTitle: { color: colors.white, fontSize: 27, fontWeight: '900', textAlign: 'center' },
  stateCopy: { color: colors.muted, fontSize: 15, lineHeight: 23, maxWidth: 520, textAlign: 'center' },
  mfaScroll: { alignItems: 'center', alignSelf: 'center', width: '100%', maxWidth: 620, paddingBottom: spacing.xxl, paddingTop: spacing.md },
  mfaCard: { ...portalFrame, alignSelf: 'stretch', backgroundColor: colors.panel, gap: spacing.md, marginTop: spacing.lg, padding: spacing.lg },
  mfaKicker: { color: colors.accent, fontSize: 11, fontWeight: '900', letterSpacing: 1.4, textTransform: 'uppercase' },
  mfaTitle: { color: colors.white, fontSize: 22, fontWeight: '900' },
  mfaCopy: { color: colors.muted, fontSize: 14, lineHeight: 21 },
  qrFrame: { alignItems: 'center', alignSelf: 'center', backgroundColor: colors.white, borderColor: colors.accent, borderWidth: 3, justifyContent: 'center', padding: spacing.sm },
  qrImage: { height: 220, width: 220 },
  manualLabel: { color: colors.muted, fontSize: 11, fontWeight: '900', letterSpacing: 1.1, textTransform: 'uppercase' },
  manualSecret: { backgroundColor: colors.ink, borderColor: colors.line, borderWidth: 1, color: colors.white, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, letterSpacing: 1.2, padding: spacing.md, textAlign: 'center' },
  errorText: { color: colors.danger, fontSize: 13, lineHeight: 19 },
  back: { alignSelf: 'flex-start', paddingVertical: spacing.sm },
  backText: { color: colors.white, fontSize: 15, fontWeight: '800' },
  securityTitle: { color: colors.white, fontSize: 15, fontWeight: '700' },
  securityCopy: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 4 },
  securityManagement: { ...portalFrame, gap: spacing.md, backgroundColor: colors.inkSoft, padding: spacing.md },
  securityManagementHeading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  securityWarning: { color: colors.silver, fontSize: 11, lineHeight: 17 },
  card: { ...portalFrame, backgroundColor: colors.panel, marginBottom: spacing.sm, padding: spacing.md },
  cardHeading: { alignItems: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'space-between' },
  cardTitle: { color: colors.white, flex: 1, minWidth: 0, fontSize: 17, fontWeight: '700' },
  cardPrimary: { color: colors.white, fontSize: 15, fontWeight: '800', marginTop: spacing.sm },
  contactPanel: { alignItems: 'stretch', backgroundColor: colors.inkSoft, borderRadius: 10, gap: 12, marginTop: 14, padding: 14 },
  contactValue: { color: colors.silver, fontSize: 14, lineHeight: 22 },
  contactActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  contactAction: { alignItems: 'center', borderWidth: 1, borderColor: colors.accent, borderRadius: 8, flexDirection: 'row', gap: 7, minHeight: 44, paddingHorizontal: 14 },
  contactDisabled: { opacity: .6 },
  contactActionText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  enquiryLabel: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: .8, marginTop: spacing.md, textTransform: 'uppercase' },
  enquiryCopy: { color: colors.white, fontSize: 14, lineHeight: 21, marginTop: spacing.xs },
  cardCopy: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 2 },
  cardMeta: { color: colors.accent, fontSize: 12, fontWeight: '800', marginTop: spacing.xs },
  staffNote: { color: colors.silver, fontSize: 12, fontWeight: '800', lineHeight: 18, marginTop: spacing.xs },
  contextLine: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 2 },
  deletionPanel: { borderTopColor: colors.line, borderTopWidth: 1, gap: spacing.md, marginTop: spacing.md, paddingTop: spacing.md },
  deletionWarning: { alignItems: 'flex-start', backgroundColor: colors.panelRaised, borderLeftWidth: 3, borderLeftColor: colors.danger, flexDirection: 'row', gap: spacing.sm, padding: spacing.md },
  deletionWarningText: { color: colors.white, flex: 1, fontSize: 12, fontWeight: '800', lineHeight: 18 },
  deletionCheck: { alignItems: 'flex-start', flexDirection: 'row', gap: spacing.sm },
  deletionCheckText: { color: colors.silver, flex: 1, fontSize: 12, fontWeight: '800', lineHeight: 18 },
  deletionError: { color: colors.danger, fontSize: 12, fontWeight: '800', lineHeight: 18 },
  integrationError: { color: colors.danger, fontSize: 11, fontWeight: '800', lineHeight: 17, marginTop: spacing.xs },
  integrationControls: { ...portalFrame, backgroundColor: colors.inkSoft, gap: spacing.sm, marginBottom: spacing.sm, padding: spacing.md },
  queueStatusRow: { alignItems: 'flex-start', flexDirection: 'row', gap: spacing.sm },
  integrationSuccess: { alignItems: 'flex-start', backgroundColor: colors.panelRaised, borderLeftWidth: 3, borderLeftColor: colors.success, flexDirection: 'row', gap: spacing.sm, padding: spacing.sm },
  integrationSuccessTitle: { color: colors.success, fontSize: 12, fontWeight: '900', textTransform: 'uppercase' },
  integrationSuccessCopy: { color: colors.silver, fontSize: 11, lineHeight: 17, marginTop: 2 },
  historyPanel: { ...portalFrame, backgroundColor: colors.inkSoft, gap: spacing.sm, marginBottom: spacing.sm, padding: spacing.md },
  historyHeading: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm, justifyContent: 'space-between', minHeight: 48 },
  historyTitle: { color: colors.white, fontSize: 15, fontWeight: '700' },
  historyMeta: { color: colors.accent, fontSize: 11, fontWeight: '800', lineHeight: 17 },
  historySelect: { alignItems: 'center', backgroundColor: colors.panelRaised, borderColor: colors.line, borderWidth: 1, flexDirection: 'row', gap: spacing.sm, minHeight: 60, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  historySelectLabel: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  historySelectValue: { color: colors.white, fontSize: 15, fontWeight: '900', marginTop: 2 },
  compactHistoryRow: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', gap: spacing.sm, paddingTop: spacing.sm },
  modalBackdrop: { alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.78)', flex: 1, justifyContent: 'center', padding: spacing.lg },
  modalCard: { ...portalFrame, backgroundColor: colors.panel, maxHeight: '72%', maxWidth: 520, padding: spacing.md, width: '100%' },
  modalHeading: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm, justifyContent: 'space-between', marginBottom: spacing.sm },
  modalTitle: { color: colors.white, flex: 1, fontSize: 18, fontWeight: '900' },
  modalClose: { alignItems: 'center', height: 48, justifyContent: 'center', width: 48, flexShrink: 0 },
  modalOptions: { flexGrow: 0 },
  modalOption: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', justifyContent: 'space-between', minHeight: 52, paddingHorizontal: spacing.sm },
  modalOptionSelected: { backgroundColor: colors.accent },
  modalOptionText: { color: colors.white, fontSize: 14, fontWeight: '800' },
  modalOptionTextSelected: { color: colors.ink },
  invitationPanel: { ...portalFrame, backgroundColor: colors.panel, gap: spacing.md, padding: spacing.md },
  invitationNotice: { color: colors.success, fontSize: 12, fontWeight: '800', lineHeight: 18 },
  testFlightStep: { alignItems: 'flex-start', backgroundColor: colors.inkSoft, flexDirection: 'row', gap: spacing.sm, padding: spacing.md },
  approvedAccountsPanel: { ...portalFrame, backgroundColor: colors.inkSoft, gap: spacing.xs, marginTop: spacing.md, padding: spacing.md },
  invitationRow: { ...portalFrame, alignItems: 'stretch', backgroundColor: colors.panel, flexDirection: 'column', gap: spacing.sm, marginBottom: spacing.xs, padding: spacing.md },
  invitationDetails: { gap: spacing.xs, minWidth: 0, width: '100%' },
  invitationTitle: { color: colors.white, fontSize: 16, fontWeight: '700', lineHeight: 23 },
  invitationEmail: { color: colors.silver, fontSize: 15, lineHeight: 22 },
  invitationDate: { color: colors.accent, fontSize: 13, lineHeight: 20 },
  badge: { alignSelf: 'flex-start', flexShrink: 1, borderColor: colors.accentDark, borderWidth: 1, color: colors.accent, fontSize: 10, fontWeight: '900', paddingHorizontal: 8, paddingVertical: 5, textTransform: 'uppercase' },
  lookupCustomerCard: { ...portalFrame, backgroundColor: colors.inkSoft, padding: spacing.md },
  lookupIdentity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  lookupInitials: { width: 48, height: 48, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: colors.silver },
  lookupInitialsText: { color: colors.ink, fontSize: 14, fontWeight: '900' },
  vehicleList: { gap: spacing.sm },
  vehicleRow: { ...portalFrame, backgroundColor: colors.panel, alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, padding: spacing.md },
  vehicleTitle: { color: colors.white, fontSize: 14, fontWeight: '800' },
  vehiclePhoto: { backgroundColor: colors.ink, borderColor: colors.line, borderWidth: 1, height: 54, resizeMode: 'contain', width: 76 },
  auditRow: { ...portalFrame, alignItems: 'center', backgroundColor: colors.panel, flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.xs, padding: spacing.sm },
  auditTitle: { color: colors.white, fontSize: 14, fontWeight: '700' },
  empty: { ...portalFrame, backgroundColor: colors.panel, padding: spacing.lg },
  emptyText: { color: colors.muted, fontSize: 14, textAlign: 'center' },
  footer: { color: colors.mutedDark, fontSize: 10, fontWeight: '900', letterSpacing: 1.1, lineHeight: 16, marginTop: spacing.xl, textAlign: 'center' },
  pressed: { opacity: .72 },
});
