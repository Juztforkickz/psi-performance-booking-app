import { workshopOdometerDate } from '@/lib/workshop-odometer';
import { Ionicons } from '@expo/vector-icons';
import { PerformanceStatusBadge } from '@/components/performance-plan-card';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Field, FormInput, PrimaryButton } from '@/components/ui';
import { VehiclePhotoPicker } from '@/components/vehicle-photo-picker';
import { CustomerProfileGate } from '@/components/customer-profile-gate';
import { PerformanceVaultCard } from '@/components/performance-vault-card';
import { GarageArtworkPicker, useGarageArtwork } from '@/components/garage-artwork-picker';
import { colors, mobileFrame, spacing } from '@/constants/brand';
import { useCustomerProfilePhotoUri } from '@/hooks/use-customer-profile-photo-uri';
import { useResponsiveLayout } from '@/hooks/use-responsive-layout';
import { formatAustralianDate } from '@/lib/australian-date';
import { archiveCustomerVehicle, saveCustomerOdometer, setCustomerPrimaryVehicle } from '@/lib/customer-account';
import { useCustomerAccount } from '@/lib/customer-account-context';
import { CUSTOMER_AUTH } from '@/lib/customer-auth';
import { useCustomerAuth } from '@/lib/customer-auth-context';
import {
  createPrivateVehicleAttachmentSignedUrl,
  createCustomerVehiclePhotoSignedUrl,
  newestCustomerVehiclePhoto,
  removeCustomerVehiclePhoto,
  uploadCustomerVehiclePhoto,
} from '@/lib/customer-private-files';
import {
  CUSTOMER_PREVIEW,
  getLatestVerifiedDynoResult,
  type PreviewVehicle,
} from '@/lib/customer-preview';
import { useCustomerPreview } from '@/lib/customer-preview-context';
import type { VehicleFileRow } from '@/lib/database.types';
import { releaseLocalVehiclePhoto } from '@/lib/local-vehicle-photo';
import { getAccountDynoRecordsFromRows } from '@/lib/vehicle-reports-account';
import type { DynoRecord, SecureVehicleAttachment } from '@/lib/vehicle-reports-preview';

const REPORT_IMAGE = require('../../../assets/images/dashboard/tile-vehicle-reports-blue-silver.jpg');

type MaintenanceDraft = {
  odometerKm: string;
};

export default function GarageScreen() {
  return <CustomerProfileGate feature="managing your garage" returnTo="/garage"><AccountGarageScreen /></CustomerProfileGate>;
}

function AccountGarageScreen() {
  const auth = useCustomerAuth();
  const { account, error, status } = useCustomerAccount();
  const secureAccountActive = CUSTOMER_AUTH.enabled && auth.status === 'signed_in';

  if (CUSTOMER_AUTH.enabled && auth.status === 'loading') {
    return <GarageAccountState copy="Restoring your account…" loading title="Opening My Garage" />;
  }

  if (secureAccountActive && status === 'loading') {
    return <GarageAccountState copy="Loading your vehicles…" loading title="Opening My Garage" />;
  }

  if (secureAccountActive && (status === 'error' || !account)) {
    return <GarageAccountState copy={error || 'Your private vehicle records could not be loaded.'} title="Garage unavailable" />;
  }

  const secureVehicles = secureAccountActive
    ? (account?.vehicles ?? []).map((vehicle): PreviewVehicle => {
      const summary = account?.serviceSummaries.find((candidate) => candidate.vehicle_id === vehicle.id);
      return {
        id: vehicle.id,
        isPrimary: vehicle.is_primary,
        lastVisit: summary?.latest_psi_service_at ?? null,
        latestPsiOdometerKm: summary?.latest_psi_odometer_km ?? null,
        latestPsiOdometerRecordedOn: summary?.latest_psi_odometer_recorded_on ?? null,
        make: vehicle.make,
        model: vehicle.model,
        nextDue: summary?.next_psi_check_in_date ?? null,
        nextPsiCheckInOdometerKm: summary?.next_psi_check_in_odometer_km ?? null,
        odometerKm: summary?.latest_customer_odometer_km ?? vehicle.odometer_km,
        registration: vehicle.registration,
        vinLastFour: vehicle.vin_last_four,
        year: vehicle.year,
      };
    })
    : null;

  if (secureVehicles && secureVehicles.length === 0) {
    return <GarageAccountState actionLabel="Add your first vehicle" copy="Your account is ready. Add a vehicle to begin." title="Your garage is ready" />;
  }

  const secureDynoRecords = secureAccountActive && account
    ? getAccountDynoRecordsFromRows(account.dynoRecords, account.vehicleFiles)
    : null;
  return <GarageContent secureDynoRecords={secureDynoRecords} secureVehicleFiles={secureAccountActive ? account?.vehicleFiles ?? [] : null} secureVehicles={secureVehicles} />;
}

function GarageAccountState({
  actionLabel,
  copy,
  loading = false,
  title,
}: {
  actionLabel?: string;
  copy: string;
  loading?: boolean;
  title: string;
}) {
  const router = useRouter();
  const { horizontalPadding } = useResponsiveLayout();

  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <View style={[styles.accountState, { paddingHorizontal: horizontalPadding }]}>
        {loading ? <ActivityIndicator color={colors.accent} size="large" /> : <Ionicons color={colors.accent} name="car-sport" size={38} />}
        <Text style={styles.accountStateTitle}>{title}</Text>
        <Text style={styles.accountStateCopy}>{copy}</Text>
        {actionLabel ? <PrimaryButton label={actionLabel} onPress={() => router.push('/account/sign-up')} /> : null}
        {!loading ? <PrimaryButton label="Open account" onPress={() => router.push('/account')} variant="outline" /> : null}
      </View>
    </SafeAreaView>
  );
}

function GarageContent({
  secureDynoRecords,
  secureVehicleFiles,
  secureVehicles,
}: {
  secureDynoRecords: readonly DynoRecord[] | null;
  secureVehicleFiles: readonly VehicleFileRow[] | null;
  secureVehicles: readonly PreviewVehicle[] | null;
}) {
  const router = useRouter();
  const { account, refreshAccount } = useCustomerAccount();
  const profilePhotoUri = useCustomerProfilePhotoUri();
  const { section } = useLocalSearchParams<{ section?: string }>();
  const { compact, horizontalPadding, largeText, tablet } = useResponsiveLayout();
  const {
    clearPendingBookingVehicle,
    prepareBookingVehicle,
    prepareBookingVehicleRecord,
    selectedVehicleId: previewSelectedVehicleId,
    selectVehicle: selectPreviewVehicle,
    setVehiclePhoto,
    updateVehicleMaintenancePreview,
    vehicleMaintenance,
    vehiclePhotos,
    vehicles: previewVehicles,
  } = useCustomerPreview();

  const vehicles = secureVehicles ?? previewVehicles;
  const [secureSelectedVehicleId, setSecureSelectedVehicleId] = useState(() => secureVehicles?.find((vehicle) => vehicle.isPrimary)?.id ?? secureVehicles?.[0]?.id ?? '');
  const [securePhotoFiles, setSecurePhotoFiles] = useState<Record<string, VehicleFileRow | null>>({});
  const [securePhotoUris, setSecurePhotoUris] = useState<Record<string, string | null>>({});
  const [vehicleSelectorOpen, setVehicleSelectorOpen] = useState(false);
  const [photoNotice, setPhotoNotice] = useState('');
  const [photoSaving, setPhotoSaving] = useState(false);
  const [vehicleActionSaving, setVehicleActionSaving] = useState(false);
  const [vehicleActionNotice, setVehicleActionNotice] = useState('');
  const [confirmRemoveVehicle, setConfirmRemoveVehicle] = useState(false);
  const selectedVehicleId = secureVehicles ? secureSelectedVehicleId : previewSelectedVehicleId;

  const selectedVehicle = vehicles.find((vehicle) => vehicle.id === selectedVehicleId) ?? vehicles[0];
  const historyImport = account?.historyImports.find((request) => request.vehicle_id === selectedVehicle.id && request.status !== 'cancelled') ?? null;
  const artwork = useGarageArtwork(selectedVehicle.id);
  const hasPhotoOverride = Object.prototype.hasOwnProperty.call(securePhotoFiles, selectedVehicle.id);
  const selectedSecurePhotoFile = hasPhotoOverride
    ? securePhotoFiles[selectedVehicle.id]
    : newestCustomerVehiclePhoto(secureVehicleFiles ?? [], selectedVehicle.id);
  const securePhotoUri = securePhotoUris[selectedVehicle.id] ?? null;
  const selectedPhoto = secureVehicles
    ? securePhotoUri ? {
      fileSize: selectedSecurePhotoFile?.file_size_bytes ?? null,
      height: 0,
      mimeType: selectedSecurePhotoFile?.mime_type ?? null,
      uri: securePhotoUri,
      width: 0,
    } : null
    : vehiclePhotos[selectedVehicle.id] ?? null;
  const previewDynoResult = getLatestVerifiedDynoResult(selectedVehicle.id);
  const dynoResults: GarageDynoResult[] = secureVehicles
    ? (secureDynoRecords ?? [])
      .filter((record) => record.vehicleId === selectedVehicle.id && record.verification === 'psi_verified')
      .map((record) => ({
        fuel: record.fuel,
        id: record.id,
        notes: record.notes,
        peakPowerHpAtHubs: record.peakPowerHpAtHubs,
        peakTorqueNmAtHubs: record.peakTorqueNmAtHubs,
        recordedAt: record.recordedAt,
        secureAttachment: record.secureAttachment ?? null,
      }))
    : previewDynoResult ? [{
      fuel: previewDynoResult.fuel,
      id: previewDynoResult.id,
      notes: previewDynoResult.summary,
      peakPowerHpAtHubs: previewDynoResult.peakPower.value,
      peakTorqueNmAtHubs: previewDynoResult.peakTorque.value,
      recordedAt: previewDynoResult.recordedAt,
      secureAttachment: null,
    }] : [];
  const buildPlan = CUSTOMER_PREVIEW.buildPlans.find((plan) => plan.vehicleId === selectedVehicle.id);
  const vehicleLabel = `${selectedVehicle.year} ${selectedVehicle.make} ${selectedVehicle.model}`;
  const dynoFirst = section === 'dyno';
  const maintenance = secureVehicles
    ? { odometerKm: selectedVehicle.odometerKm }
    : vehicleMaintenance[selectedVehicle.id] ?? { odometerKm: selectedVehicle.odometerKm };
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [maintenanceDraft, setMaintenanceDraft] = useState<MaintenanceDraft>({
    odometerKm: maintenance.odometerKm?.toString() ?? '',
  });
  const [maintenanceError, setMaintenanceError] = useState('');
  const [maintenanceNotice, setMaintenanceNotice] = useState('');
  const [maintenanceSaving, setMaintenanceSaving] = useState(false);

  useEffect(() => {
    if (!secureVehicles || !selectedSecurePhotoFile || securePhotoUris[selectedVehicle.id]) return;
    let active = true;
    createCustomerVehiclePhotoSignedUrl(selectedSecurePhotoFile)
      .then((uri) => {
        if (active) setSecurePhotoUris((current) => ({ ...current, [selectedVehicle.id]: uri }));
      })
      .catch(() => {
        if (active) setPhotoNotice('Your private vehicle photo could not be opened. Refresh the account or try again.');
      });
    return () => { active = false; };
  }, [securePhotoUris, secureVehicles, selectedSecurePhotoFile, selectedVehicle.id]);

  const changeVehiclePhoto = async (photo: Parameters<typeof setVehiclePhoto>[1]) => {
    if (!secureVehicles) {
      setVehiclePhoto(selectedVehicle.id, photo);
      return;
    }

    setPhotoSaving(true);
    setPhotoNotice('');
    const previousUri = securePhotoUris[selectedVehicle.id] ?? null;
    try {
      if (!photo) {
        if (!selectedSecurePhotoFile) return;
        const result = await removeCustomerVehiclePhoto(selectedSecurePhotoFile);
        setSecurePhotoFiles((current) => ({ ...current, [selectedVehicle.id]: null }));
        setSecurePhotoUris((current) => ({ ...current, [selectedVehicle.id]: null }));
        setPhotoNotice(result.storageRemoved
          ? 'Your customer-added vehicle photo was removed from the private account.'
          : 'The photo was removed from your account view. PSI must clean up the remaining private file.');
      } else {
        setSecurePhotoUris((current) => ({ ...current, [selectedVehicle.id]: photo.uri }));
        const result = await uploadCustomerVehiclePhoto(selectedVehicle.id, photo);
        setSecurePhotoFiles((current) => ({ ...current, [selectedVehicle.id]: result.file }));
        setSecurePhotoUris((current) => ({ ...current, [selectedVehicle.id]: result.signedUrl }));
        setPhotoNotice(result.cleanupWarning ?? 'Your vehicle photo was saved privately to this account.');
      }
      refreshAccount();
    } catch {
      setSecurePhotoUris((current) => ({ ...current, [selectedVehicle.id]: previousUri }));
      setPhotoNotice('The private photo was not changed. Choose a JPEG, PNG or WebP image under 8 MB and try again.');
    } finally {
      if (photo) releaseLocalVehiclePhoto(photo);
      setPhotoSaving(false);
    }
  };

  const resetMaintenanceDraft = (vehicle: PreviewVehicle) => {
    const local = vehicleMaintenance[vehicle.id];
    setMaintenanceDraft({
      odometerKm: (secureVehicles ? vehicle.odometerKm : local?.odometerKm ?? vehicle.odometerKm)?.toString() ?? '',
    });
  };

  const selectGarageVehicle = (vehicleId: string) => {
    const vehicle = vehicles.find((candidate) => candidate.id === vehicleId);
    if (!vehicle) return;
    resetMaintenanceDraft(vehicle);
    setMaintenanceOpen(false);
    setVehicleSelectorOpen(false);
    setMaintenanceError('');
    setMaintenanceNotice('');
    setVehicleActionNotice('');
    setConfirmRemoveVehicle(false);
    if (secureVehicles) {
      setSecureSelectedVehicleId(vehicleId);
    }
    else selectPreviewVehicle(vehicleId);
  };

  const makePrimaryVehicle = async () => {
    if (!secureVehicles || selectedVehicle.isPrimary) return;
    setVehicleActionSaving(true);
    setVehicleActionNotice('');
    try {
      await setCustomerPrimaryVehicle(selectedVehicle.id);
      clearPendingBookingVehicle();
      refreshAccount();
      setVehicleActionNotice(`${selectedVehicle.make} ${selectedVehicle.model} is now your primary vehicle for your home tile and new bookings.`);
    } catch {
      setVehicleActionNotice('The primary vehicle could not be changed. Please try again.');
    } finally {
      setVehicleActionSaving(false);
    }
  };

  const removeVehicle = async () => {
    if (!secureVehicles || selectedVehicle.isPrimary) return;
    setVehicleActionSaving(true);
    setVehicleActionNotice('');
    try {
      await archiveCustomerVehicle(selectedVehicle.id);
      clearPendingBookingVehicle();
      setSecureSelectedVehicleId(secureVehicles.find((vehicle) => vehicle.isPrimary)?.id ?? '');
      setConfirmRemoveVehicle(false);
      refreshAccount();
      setVehicleActionNotice('The vehicle was removed from your garage. PSI records were kept.');
    } catch (error) {
      setVehicleActionNotice(error instanceof Error ? error.message : 'The vehicle could not be removed. Please try again.');
    } finally {
      setVehicleActionSaving(false);
    }
  };

  const heroSource = selectedPhoto ? { uri: selectedPhoto.uri } : artwork.art.source;

  const openBookingForVehicle = (type: 'service' | 'dyno' | 'diagnostics') => {
    if (secureVehicles) prepareBookingVehicleRecord(selectedVehicle);
    else prepareBookingVehicle(selectedVehicle.id);
    router.push({ pathname: '/booking', params: { type } });
  };

  const saveMaintenancePreview = async () => {
    const odometerKm = maintenanceDraft.odometerKm ? Number(maintenanceDraft.odometerKm) : null;
    if (odometerKm !== null && (!Number.isInteger(odometerKm) || odometerKm < 0 || odometerKm > 9999999)) {
      setMaintenanceNotice('');
      setMaintenanceError('Enter a valid odometer reading, or leave the field blank.');
      return;
    }
    if (secureVehicles && odometerKm !== null && selectedVehicle.odometerKm !== null && odometerKm < selectedVehicle.odometerKm) {
      setMaintenanceNotice('');
      setMaintenanceError(`A new customer reading cannot be lower than the latest saved reading of ${selectedVehicle.odometerKm.toLocaleString('en-AU')} km.`);
      return;
    }

    setMaintenanceSaving(true);
    try {
      if (secureVehicles && odometerKm !== null && odometerKm !== selectedVehicle.odometerKm) {
        await saveCustomerOdometer(selectedVehicle.id, odometerKm);
        refreshAccount();
      }
      updateVehicleMaintenancePreview(selectedVehicle.id, {
        customerLastServiceDate: null,
        customerNextCheckInDate: null,
        odometerKm,
      });
      setMaintenanceError('');
      setMaintenanceNotice(secureVehicles
        ? `Odometer ${odometerKm !== null && odometerKm !== selectedVehicle.odometerKm ? 'updated' : 'unchanged'}.`
        : 'Demo odometer updated for this session.');
      setMaintenanceOpen(false);
    } catch {
      setMaintenanceNotice('');
      setMaintenanceError('The odometer could not be saved. Sign in again and try once more.');
    } finally {
      setMaintenanceSaving(false);
    }
  };

  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingHorizontal: horizontalPadding }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>{secureVehicles ? 'Your vehicles' : 'Garage preview'}</Text>
            <Text maxFontSizeMultiplier={1.8} style={[styles.title, compact && styles.titleCompact]}>My Garage</Text>
          </View>
          <Pressable
            accessibilityLabel="Account setup"
            accessibilityRole="button"
            onPress={() => router.push('/account')}
            style={({ pressed }) => [styles.accountButton, pressed && styles.pressed]}
          >
            {profilePhotoUri ? (
              <Image accessibilityIgnoresInvertColors accessibilityLabel="Your profile photo" resizeMode="cover" source={{ uri: profilePhotoUri }} style={styles.accountPhoto} />
            ) : (
              <Ionicons color={colors.ink} name="person" size={20} />
            )}
          </Pressable>
        </View>

        {secureVehicles ? <PerformanceStatusBadge /> : null}
        <View accessibilityRole="alert" style={styles.previewNotice}>
          <Text style={styles.previewNoticeTitle}>{secureVehicles ? 'Your private garage' : 'Demo garage'}</Text>
          <Text style={styles.previewNoticeCopy}>
            {secureVehicles
              ? 'Your vehicles, PSI history, photos and customer odometer are private to your account.'
              : 'These example details and photos clear when the demo closes.'}
          </Text>
        </View>

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>Your vehicles</Text>
          <Text style={styles.sectionMeta}>{vehicles.length} {vehicles.length === 1 ? 'vehicle' : 'vehicles'}</Text>
        </View>
        <View style={styles.vehicleSelectorRow}>
          <Pressable
            accessibilityHint={vehicles.length > 1 ? 'Opens your saved vehicle list' : 'Shows your selected vehicle'}
            accessibilityLabel={`Selected vehicle, ${vehicleLabel}`}
            accessibilityRole="button"
            accessibilityState={{ expanded: vehicleSelectorOpen }}
            onPress={() => setVehicleSelectorOpen((current) => !current)}
            style={({ pressed }) => [styles.selectedVehicleChoice, pressed && styles.pressed]}
          >
            <Ionicons color={colors.selectionText} name="car-sport" size={21} />
            <View style={styles.vehicleChoiceCopy}>
              <Text numberOfLines={1} style={[styles.vehicleChoiceTitle, styles.vehicleChoiceTextSelected]}>{selectedVehicle.make} {selectedVehicle.model}</Text>
              <Text numberOfLines={1} style={[styles.vehicleChoiceMeta, styles.vehicleChoiceMetaSelected]}>{selectedVehicle.year} · {selectedVehicle.registration}</Text>
            </View>
            <Ionicons color={colors.selectionText} name={vehicleSelectorOpen ? 'chevron-up' : 'chevron-down'} size={19} />
          </Pressable>
          <Pressable
            accessibilityLabel="Add vehicle"
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/account/sign-up', params: { mode: 'add' } })}
            style={({ pressed }) => [styles.addVehicle, pressed && styles.pressed]}
          >
            <Ionicons color={colors.accent} name="add" size={20} />
            <Text adjustsFontSizeToFit minimumFontScale={0.8} numberOfLines={1} style={styles.addVehicleText}>Add Vehicle</Text>
          </Pressable>
        </View>
        {vehicleSelectorOpen ? (
          <View accessibilityRole="radiogroup" style={styles.vehicleDropdown}>
            {vehicles.map((vehicle) => {
              const selected = vehicle.id === selectedVehicle.id;
              return (
                <Pressable
                  accessibilityLabel={`${vehicle.year} ${vehicle.make} ${vehicle.model}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  key={vehicle.id}
                  onPress={() => selectGarageVehicle(vehicle.id)}
                  style={({ pressed }) => [styles.vehicleDropdownChoice, selected && styles.vehicleDropdownChoiceSelected, pressed && styles.pressed]}
                >
                  <Ionicons color={selected ? colors.selectionText : colors.accent} name="car-sport" size={20} />
                  <View style={styles.vehicleChoiceCopy}>
                    <Text style={[styles.vehicleChoiceTitle, selected && styles.vehicleChoiceTextSelected]}>{vehicle.make} {vehicle.model}</Text>
                    <Text style={[styles.vehicleChoiceMeta, selected && styles.vehicleChoiceMetaSelected]}>{vehicle.year} · {vehicle.registration}</Text>
                  </View>
                  {selected ? <Ionicons color={colors.selectionText} name="checkmark-circle" size={20} /> : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={[styles.vehicleCard, (tablet && !largeText) && styles.vehicleCardWide]}>
          <View style={[styles.vehicleImageFrame, (tablet && !largeText) && styles.vehicleImageFrameWide]}>
            <Image
              accessibilityLabel={selectedPhoto ? `Selected photo of ${vehicleLabel}` : `Generic garage artwork; no photo selected for ${vehicleLabel}`}
              resizeMode={selectedPhoto ? 'contain' : 'cover'}
              source={heroSource}
              style={selectedPhoto ? styles.fillImage : { width: '100%', height: '222%', position: 'absolute', top: '-70%' }}
            />
            {!selectedPhoto ? (
              <View style={styles.exampleImageLabel}>
                <Text style={styles.exampleImageLabelText}>{artwork.art.label} · garage illustration</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.vehicleDetails}>
            <View style={styles.vehicleDetailsHeader}>
              <Text style={[styles.primaryLabel, styles.vehicleTypeLabel]}>{selectedVehicle.isPrimary ? 'Primary vehicle' : 'Garage vehicle'}</Text>
              <VehiclePhotoPicker
                display="quick"
                onChange={(photo) => void changeVehiclePhoto(photo)}
                saving={photoSaving}
                storageMode={secureVehicles ? 'private_account' : 'local_preview'}
                value={selectedPhoto}
                vehicleLabel={vehicleLabel}
              />
            </View>
            {photoNotice ? <Text accessibilityRole="alert" style={styles.vehiclePhotoNotice}>{photoNotice}</Text> : null}
            <Text maxFontSizeMultiplier={1.7} style={styles.vehicleName}>{vehicleLabel}</Text>
            <View style={styles.statGrid}>
              <VehicleStat label="Registration" value={selectedVehicle.registration} />
              <VehicleStat
                label="Customer odometer"
                value={maintenance.odometerKm == null ? 'Not added' : `${maintenance.odometerKm.toLocaleString('en-AU')} km`}
              />
              <VehicleStat label="Last PSI service" value={formatShortDate(selectedVehicle.lastVisit)} />
              <VehicleStat label="Next PSI check-in" value={formatShortDate(selectedVehicle.nextDue)} />
              {secureVehicles ? <VehicleStat label="Latest PSI odometer" value={formatOdometer(selectedVehicle.latestPsiOdometerKm)} detail={selectedVehicle.latestPsiOdometerKm != null ? workshopOdometerDate(selectedVehicle.latestPsiOdometerRecordedOn) : undefined} /> : null}
              {secureVehicles ? <VehicleStat label="Next PSI odometer" value={formatOdometer(selectedVehicle.nextPsiCheckInOdometerKm)} /> : null}
            </View>
          </View>
        </View>

        <GarageArtworkPicker key={selectedVehicle.id} selectedId={artwork.art.id} onSelect={artwork.select} vehicle={selectedVehicle} hasVehiclePhoto={Boolean(selectedPhoto)} />
        {artwork.error ? <Text accessibilityRole="alert" style={styles.vehiclePhotoNotice}>{artwork.error}</Text> : null}
        <PerformanceVaultCard vehicleId={selectedVehicle.id} />
        {secureVehicles ? <View style={[styles.historyImportCard, historyImport?.status === 'completed' && styles.historyImportCardComplete]}>
          <View style={styles.maintenanceHeading}>
            <View style={styles.maintenanceHeadingCopy}>
              <Text style={styles.primaryLabel}>{historyImport ? 'PSI history import' : 'One time service'}</Text>
              <Text style={styles.maintenanceTitle}>{historyImport?.status === 'completed' ? 'Your imported history is ready' : historyImport ? 'Track your history import' : 'Bring previous PSI history into the\u00a0app'}</Text>
              <Text style={styles.bodyCopy}>{historyImport
                ? historyImport.status === 'needs_information'
                  ? 'PSI needs another detail before the import can continue.'
                  : historyImport.status === 'completed'
                    ? `${historyImport.imported_item_count} verified ${historyImport.imported_item_count === 1 ? 'item is' : 'items are'} now available for this vehicle.`
                    : 'Follow PSI review and import progress for this vehicle.'
                : 'PSI can locate and organise eligible older invoices, service records, dyno results, photos and documents.'}</Text>
            </View>
            <Ionicons color={colors.accent} name={historyImport?.status === 'completed' ? 'checkmark-circle' : 'archive-outline'} size={26} />
          </View>
          {!historyImport ? <View style={styles.historyImportPrice}><Text style={styles.priceText}>AUD $199</Text><Text style={styles.priceMeta}>Once only · one vehicle</Text></View> : null}
          <PrimaryButton label={historyImport ? 'Open history import' : 'View history import details'} onPress={() => router.push({ pathname: '/history-import' as never, params: { vehicleId: selectedVehicle.id } })} />
        </View> : null}
        <View style={styles.maintenanceCard}>
          <View style={styles.maintenanceHeading}>
            <View style={styles.maintenanceHeadingCopy}>
              <Text style={styles.primaryLabel}>Vehicle upkeep</Text>
              <Text style={styles.maintenanceTitle}>Odometer</Text>
              <Text style={styles.bodyCopy}>Keep your current customer odometer reading with this vehicle.</Text>
            </View>
            <Ionicons color={colors.accent} name="create-outline" size={24} />
          </View>
          <Text style={styles.maintenanceBoundary}>Your reading stays separate from PSI workshop service records.</Text>
          {maintenanceOpen ? (
            <View style={styles.maintenanceForm}>
              <Field hint="Customer reading · kilometres" label="Customer odometer">
                <FormInput
                  keyboardType="number-pad"
                  maxLength={7}
                  onChangeText={(odometerKm) => setMaintenanceDraft((draft) => ({ ...draft, odometerKm: odometerKm.replace(/\D/g, '') }))}
                  placeholder="84210"
                  value={maintenanceDraft.odometerKm}
                />
              </Field>
              {maintenanceError ? <Text accessibilityRole="alert" style={styles.maintenanceError}>{maintenanceError}</Text> : null}
              <View style={styles.maintenanceActions}>
                <PrimaryButton label={secureVehicles ? 'Save details' : 'Save demo details'} loading={maintenanceSaving} onPress={() => void saveMaintenancePreview()} />
                <PrimaryButton disabled={maintenanceSaving} label="Cancel" onPress={() => { setMaintenanceOpen(false); setMaintenanceError(''); }} variant="outline" />
              </View>
            </View>
          ) : (
            <View style={styles.maintenanceActions}>
              <PrimaryButton label="Edit details" onPress={() => { setMaintenanceNotice(''); setMaintenanceOpen(true); }} />
              <PrimaryButton label="Service history" onPress={() => router.push('/vehicle-reports')} variant="outline" />
            </View>
          )}
          {maintenanceNotice ? <Text accessibilityRole="alert" style={styles.maintenanceNotice}>{maintenanceNotice}</Text> : null}
          <Text style={styles.maintenanceExpiry}>{secureVehicles ? 'Odometer updates save to your account.' : 'Demo odometer changes clear when the app closes.'}</Text>
        </View>

        {secureVehicles ? <View style={styles.dynoCard}><Text style={styles.bodyCopy}>Dyno results and graphs are in your Performance+ reports.</Text><PrimaryButton label="Open vehicle reports" onPress={() => router.push({ pathname: '/vehicle-reports', params: { vehicleId: selectedVehicle.id } })} variant="outline" /></View> : null}
        {!secureVehicles && dynoFirst ? <DynoResultCard accountConnected={false} key={`dyno-first-${selectedVehicle.id}`} onOpenReports={() => router.push({ pathname: '/vehicle-reports', params: { vehicleId: selectedVehicle.id } })} results={dynoResults} vehicleLabel={vehicleLabel} /> : null}

        {!secureVehicles && !dynoFirst ? <DynoResultCard accountConnected={false} key={`dyno-${selectedVehicle.id}`} onOpenReports={() => router.push({ pathname: '/vehicle-reports', params: { vehicleId: selectedVehicle.id } })} results={dynoResults} vehicleLabel={vehicleLabel} /> : null}

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>Plan & Build</Text>
          <Text style={styles.sectionMeta}>With PSI</Text>
        </View>
        <View style={[styles.buildCard, (tablet && !largeText) && styles.buildCardWide]}>
          <View style={[styles.buildImageFrame, (tablet && !largeText) && styles.buildImageFrameWide]}>
            <Image
              accessibilityLabel="Illustrated engine and performance build plan"
              resizeMode="contain"
              source={require('../../../assets/images/dashboard/tile-plan-build-blue-silver.jpg')}
              style={styles.fillImage}
            />
          </View>
          <View style={styles.buildBody}>
            <Text style={styles.primaryLabel}>{buildPlan ? 'Example active plan' : 'Start with your goal'}</Text>
            <Text style={styles.buildTitle}>{buildPlan?.title ?? 'Plan the next stage'}</Text>
            {buildPlan?.objective ? <Text style={styles.bodyCopy}>{buildPlan.objective}</Text> : null}
            {buildPlan ? (
              <View style={styles.stageList}>
                {buildPlan.stages.map((stage) => (
                  <View key={stage.id} style={styles.stage}>
                    <View style={[styles.stageMark, stage.status === 'current' && styles.stageMarkCurrent]} />
                    <View style={styles.stageCopy}>
                      <Text style={styles.stageTitle}>{stage.title}</Text>
                      <Text style={styles.stageStatus}>{stage.status.replace('_', ' ')}</Text>
                    </View>
                  </View>
                ))}
              </View>
            ) : null}
            <PrimaryButton label="Open Plan & Build" onPress={() => router.push({ pathname: '/parts', params: { vehicleId: selectedVehicle.id } })} />
          </View>
        </View>

        <View style={styles.actions}>
          <PrimaryButton label="Book service for this vehicle" onPress={() => openBookingForVehicle('service')} />
          <PrimaryButton label="Book diagnostics or repairs" onPress={() => openBookingForVehicle('diagnostics')} variant="outline" />
          <PrimaryButton label="Book dyno for this vehicle" onPress={() => openBookingForVehicle('dyno')} variant="outline" />
          {secureVehicles && !selectedVehicle.isPrimary ? <PrimaryButton label="Make this my primary vehicle" loading={vehicleActionSaving} onPress={() => void makePrimaryVehicle()} variant="outline" /> : null}
          <PrimaryButton label={secureVehicles ? 'Edit account and primary photo' : 'Open demo account setup'} onPress={() => router.push('/account/sign-up')} variant="outline" />
          {secureVehicles && !selectedVehicle.isPrimary ? (
            confirmRemoveVehicle ? (
              <View style={styles.maintenanceForm}>
                <Text style={styles.bodyCopy}>Remove {vehicleLabel} from your garage? Its PSI history and files are kept, but the car will no longer appear in your active garage. An open booking must be resolved first.</Text>
                <PrimaryButton label="Confirm remove vehicle" loading={vehicleActionSaving} onPress={() => void removeVehicle()} />
                <PrimaryButton label="Keep vehicle" onPress={() => setConfirmRemoveVehicle(false)} variant="outline" />
              </View>
            ) : <PrimaryButton label="Remove this vehicle" onPress={() => setConfirmRemoveVehicle(true)} variant="outline" />
          ) : null}
          {vehicleActionNotice ? <Text accessibilityRole="alert" style={styles.vehiclePhotoNotice}>{vehicleActionNotice}</Text> : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function VehicleStat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
        {detail ? <Text style={styles.statLabel}>{detail}</Text> : null}
    </View>
  );
}

type GarageDynoResult = {
  fuel: string;
  id: string;
  notes: string;
  peakPowerHpAtHubs: number;
  peakTorqueNmAtHubs: number | null;
  recordedAt: string;
  secureAttachment: SecureVehicleAttachment | null;
};

function DynoResultCard({
  accountConnected,
  onOpenReports,
  results,
  vehicleLabel,
}: {
  accountConnected: boolean;
  onOpenReports: () => void;
  results: GarageDynoResult[];
  vehicleLabel: string;
}) {
  const [selectedResultId, setSelectedResultId] = useState(results[0]?.id ?? '');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [graphState, setGraphState] = useState<{ attachmentId: string; error: string; uri: string | null } | null>(null);
  const result = results.find((candidate) => candidate.id === selectedResultId) ?? results[0] ?? null;
  const imageAttachment = result?.secureAttachment?.mimeType.startsWith('image/') ? result.secureAttachment : null;
  const graphStateMatches = Boolean(imageAttachment && graphState?.attachmentId === imageAttachment.id);
  const graphUri = graphStateMatches ? graphState?.uri ?? null : null;
  const graphError = graphStateMatches ? graphState?.error ?? '' : '';
  const graphLoading = Boolean(imageAttachment && !graphStateMatches);

  useEffect(() => {
    let active = true;
    if (!imageAttachment) return;
    void createPrivateVehicleAttachmentSignedUrl(imageAttachment)
      .then((uri) => {
        if (active) setGraphState({ attachmentId: imageAttachment.id, error: '', uri });
      })
      .catch(() => {
        if (active) setGraphState({ attachmentId: imageAttachment.id, error: 'The private dyno graph could not be loaded. Open Reports to try again.', uri: null });
      });
    return () => { active = false; };
  }, [imageAttachment]);

  return (
    <View style={styles.dynoCard}>
      <View style={styles.dynoBody}>
        <View style={styles.dynoHeading}>
          <View style={styles.dynoHeadingCopy}>
            <Text style={styles.primaryLabel}>Latest PSI-verified hub dyno result</Text>
            <Text style={styles.dynoTitle}>{vehicleLabel}</Text>
            {result ? <Text style={styles.bodyCopy}>{formatShortDate(result.recordedAt)} · {result.fuel}</Text> : null}
          </View>
          <View style={styles.verifiedBadge}>
            <Ionicons color={colors.ink} name="checkmark" size={14} />
            <Text style={styles.verifiedText}>PSI</Text>
          </View>
        </View>
        {result ? (
          <>
            {results.length > 1 ? (
              <View>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: historyOpen }} onPress={() => setHistoryOpen((current) => !current)} style={({ pressed }) => [styles.dynoRunSelector, pressed && styles.pressed]}>
                  <View style={styles.dynoHeadingCopy}>
                    <Text style={styles.resultLabel}>Selected dyno run</Text>
                    <Text style={styles.dynoRunSelectorText}>{formatShortDate(result.recordedAt)} · {result.fuel}</Text>
                  </View>
                  <Ionicons color={colors.white} name={historyOpen ? 'chevron-up' : 'chevron-down'} size={19} />
                </Pressable>
                {historyOpen ? <View accessibilityRole="radiogroup" style={styles.dynoRunDropdown}>{results.map((candidate) => {
                  const selected = candidate.id === result.id;
                  return <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} key={candidate.id} onPress={() => { setSelectedResultId(candidate.id); setHistoryOpen(false); }} style={({ pressed }) => [styles.dynoRunChoice, selected && styles.dynoRunChoiceSelected, pressed && styles.pressed]}><Text style={[styles.dynoRunChoiceText, selected && styles.dynoRunChoiceTextSelected]}>{formatShortDate(candidate.recordedAt)} · {candidate.fuel}</Text>{selected ? <Ionicons color={colors.ink} name="checkmark-circle" size={18} /> : null}</Pressable>;
                })}</View> : null}
              </View>
            ) : null}
            <View style={styles.dynoGraphFrame}>
              {graphUri ? <Image accessibilityLabel={`Private dyno graph for ${vehicleLabel}`} resizeMode="contain" source={{ uri: graphUri }} style={styles.fillImage} /> : graphLoading ? <ActivityIndicator color={colors.accent} size="large" /> : (
                <View style={styles.dynoGraphPlaceholder}>
                  <Image accessibilityLabel="PSI vehicle report illustration" resizeMode="contain" source={REPORT_IMAGE} style={styles.dynoGraphPlaceholderImage} />
                  <Text style={styles.dynoGraphPlaceholderText}>{result.secureAttachment?.mimeType === 'application/pdf' ? 'Dyno report available as a private PDF' : result.secureAttachment ? 'Private graph available in Reports' : 'No graph image attached to this run'}</Text>
                </View>
              )}
            </View>
            {graphError ? <Text accessibilityRole="alert" style={styles.maintenanceError}>{graphError}</Text> : null}
            {result.secureAttachment?.mimeType === 'application/pdf' ? <PrimaryButton label="Open dyno PDF" variant="outline" onPress={() => {
              const attachment = result.secureAttachment;
              if (attachment) void createPrivateVehicleAttachmentSignedUrl(attachment).then(uri => Linking.openURL(uri)).catch(onOpenReports);
            }} /> : null}
            <View style={styles.resultGrid}>
              <ResultValue label="Peak power" value={`${result.peakPowerHpAtHubs}`} unit="HP at hubs" />
              <ResultValue label="Peak torque" value={result.peakTorqueNmAtHubs == null ? '—' : `${result.peakTorqueNmAtHubs}`} unit="Nm at hubs" />
            </View>
            <View style={styles.resultMeta}>
              {result.notes ? <Text numberOfLines={2} style={styles.bodyCopy}>{result.notes}</Text> : null}
              <Text style={styles.readOnly}>Read-only for customers · PSI publishes each verified run</Text>
            </View>
            <PrimaryButton label="Open full dyno history" onPress={onOpenReports} variant="outline" />
          </>
        ) : (
          <View style={styles.emptyResult}>
            <Text style={styles.emptyResultTitle}>No PSI result published yet</Text>
            <Text style={styles.bodyCopy}>Verified results will appear here after PSI completes and publishes a hub-dyno session.</Text>
          </View>
        )}
        <Text style={styles.disclaimer}>{accountConnected ? 'Figures follow the measurement basis and conditions recorded on the PSI run report.' : 'Example display only. Figures and conditions are demonstration data.'}</Text>
      </View>
    </View>
  );
}

function ResultValue({ label, unit, value }: { label: string; unit: string; value: string }) {
  return (
    <View style={styles.resultValue}>
      <Text style={styles.resultLabel}>{label}</Text>
      <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.5} numberOfLines={1} style={styles.resultNumber}>{value}</Text>
      <Text style={styles.resultUnit}>{unit}</Text>
    </View>
  );
}

function formatShortDate(value: string | null) {
  return formatAustralianDate(value);
}

function formatOdometer(value: number | null | undefined) {
  return value == null ? 'Not recorded' : `${value.toLocaleString('en-AU')} km`;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'transparent' },
  accountState: { flex: 1, width: '100%', maxWidth: 560, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  accountStateTitle: { color: colors.white, fontSize: 24, fontWeight: '900', textAlign: 'center', textTransform: 'uppercase' },
  accountStateCopy: { maxWidth: 420, color: colors.muted, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  scroll: { width: '100%', maxWidth: 980, alignSelf: 'center', gap: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xxl + spacing.lg },
  header: { minHeight: 68, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  headerCopy: { flex: 1, gap: spacing.xs },
  eyebrow: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1.3, textTransform: 'uppercase' },
  title: { color: colors.white, fontSize: 39, fontWeight: '900', letterSpacing: -1.5, lineHeight: 41, textTransform: 'uppercase' },
  titleCompact: { fontSize: 33, lineHeight: 35 },
  accountButton: { ...mobileFrame, width: 46, height: 46, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderRadius: 23, backgroundColor: colors.white },
  accountPhoto: { width: '100%', height: '100%' },
  previewNotice: { ...mobileFrame, gap: spacing.xs, backgroundColor: colors.noticeSurface, padding: spacing.md },
  previewNoticeTitle: { color: colors.onNotice, fontSize: 11, fontWeight: '900', letterSpacing: 1, textTransform: 'uppercase' },
  previewNoticeCopy: { color: colors.onNoticeMuted, fontSize: 11, lineHeight: 17 },
  sectionHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.md, marginTop: spacing.sm },
  sectionTitle: { color: colors.white, fontSize: 15, fontWeight: '900', letterSpacing: .8, textTransform: 'uppercase' },
  sectionMeta: { color: colors.accent, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  vehicleSelectorRow: { width: '100%', flexDirection: 'row', alignItems: 'stretch', gap: spacing.sm },
  selectedVehicleChoice: { ...mobileFrame, minWidth: 0, minHeight: 70, flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.selectionSurface, padding: spacing.md },
  vehicleChoiceCopy: { flex: 1, minWidth: 0, gap: 2 },
  vehicleChoiceTitle: { color: colors.white, fontSize: 12, fontWeight: '900' },
  vehicleChoiceTextSelected: { color: colors.selectionText },
  vehicleChoiceMeta: { color: colors.muted, fontSize: 10, textTransform: 'uppercase' },
  vehicleChoiceMetaSelected: { color: colors.selectionMuted },
  addVehicle: { ...mobileFrame, width: 132, minHeight: 70, flexShrink: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, backgroundColor: colors.ink, paddingHorizontal: spacing.sm },
  addVehicleText: { flexShrink: 1, color: colors.white, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  vehicleDropdown: { ...mobileFrame, overflow: 'hidden', backgroundColor: colors.panel },
  vehicleDropdownChoice: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.line, padding: spacing.md },
  vehicleDropdownChoiceSelected: { backgroundColor: colors.selectionSurface },
  vehicleCard: { ...mobileFrame, overflow: 'hidden', backgroundColor: colors.panel },
  vehicleCardWide: { flexDirection: 'row' },
    vehicleImageFrame: { width: '100%', aspectRatio: 16 / 9, overflow: 'hidden', backgroundColor: '#090909' },
    vehicleImageFrameWide: { width: '48%', aspectRatio: 16 / 9, alignSelf: 'center' },
  fillImage: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%' },
  exampleImageLabel: { position: 'absolute', right: spacing.sm, bottom: spacing.sm, left: spacing.sm, backgroundColor: 'rgba(0,0,0,.84)', paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  exampleImageLabelText: { color: '#DBE3E7', fontSize: 8, fontWeight: '900', letterSpacing: .5, textAlign: 'center', textTransform: 'uppercase' },
  vehicleDetails: { flex: 1, minWidth: 0, gap: spacing.md, padding: spacing.lg },
  vehicleDetailsHeader: { width: '100%', flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.sm },
  vehicleTypeLabel: { flex: 1, minWidth: 0, paddingTop: 12 },
  vehiclePhotoNotice: { color: colors.silver, fontSize: 10, fontWeight: '800', lineHeight: 16 },
  primaryLabel: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1, textTransform: 'uppercase' },
  vehicleName: { color: colors.white, fontSize: 22, fontWeight: '900', lineHeight: 26, textTransform: 'uppercase' },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  stat: { width: '47%', flexGrow: 1, minWidth: 125, gap: 3, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.sm },
  statLabel: { color: colors.muted, fontSize: 9, fontWeight: '800', letterSpacing: .5, textTransform: 'uppercase' },
  statValue: { color: colors.white, fontSize: 12, fontWeight: '800' },
  localMaintenanceLabel: { color: colors.accent, fontSize: 9, fontWeight: '900', lineHeight: 14, textTransform: 'uppercase' },
  maintenanceCard: { ...mobileFrame, gap: spacing.md, backgroundColor: colors.panel, padding: spacing.lg },
  historyImportCard: { ...mobileFrame, gap: spacing.md, borderColor: colors.accent, backgroundColor: colors.panel, padding: spacing.lg },
  historyImportCardComplete: { borderWidth: 2 },
  historyImportPrice: { alignItems: 'flex-start', gap: spacing.xs, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.md },
  priceText: { color: colors.white, fontSize: 25, fontWeight: '900' },
  priceMeta: { maxWidth: '100%', color: colors.accent, fontSize: 10, lineHeight: 15, fontWeight: '900', textAlign: 'left', textTransform: 'uppercase' },
  maintenanceHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  maintenanceHeadingCopy: { flex: 1, gap: spacing.xs },
  maintenanceTitle: { color: colors.white, fontSize: 18, fontWeight: '900', textTransform: 'uppercase' },
  maintenanceBoundary: { color: colors.silver, fontSize: 10, fontWeight: '800', lineHeight: 16 },
  maintenanceForm: { gap: spacing.md },
  maintenanceDateGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  maintenanceDateField: { flex: 1, minWidth: 180 },
  maintenanceActions: { gap: spacing.sm },
  maintenanceError: { color: '#FF9F91', fontSize: 11, fontWeight: '800', lineHeight: 17 },
  maintenanceNotice: { color: colors.silver, fontSize: 11, fontWeight: '800', lineHeight: 17 },
  maintenanceExpiry: { color: colors.mutedDark, fontSize: 9, lineHeight: 14 },
  dynoCard: { ...mobileFrame, backgroundColor: colors.panel },
  dynoBody: { gap: spacing.md, padding: spacing.md },
  dynoHeading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dynoHeadingCopy: { flex: 1, gap: spacing.xs },
  dynoTitle: { color: colors.white, fontSize: 16, fontWeight: '900', textTransform: 'uppercase' },
  verifiedBadge: { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 16, backgroundColor: colors.silver, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  verifiedText: { color: colors.ink, fontSize: 9, fontWeight: '900' },
  dynoRunSelector: { borderRadius: 18, minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.ink, padding: spacing.md },
  dynoRunSelectorText: { color: colors.white, fontSize: 11, fontWeight: '900', textTransform: 'uppercase' },
  dynoRunDropdown: { overflow: 'hidden', borderWidth: 1, borderTopWidth: 0, borderColor: colors.line, backgroundColor: colors.ink },
  dynoRunChoice: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.line, paddingHorizontal: spacing.md },
  dynoRunChoiceSelected: { backgroundColor: colors.silver },
  dynoRunChoiceText: { flex: 1, color: colors.white, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  dynoRunChoiceTextSelected: { color: colors.ink },
  dynoGraphFrame: { ...mobileFrame, width: '100%', aspectRatio: 16 / 10, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink },
  dynoGraphPlaceholder: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg },
  dynoGraphPlaceholderImage: { width: 110, height: 92 },
  dynoGraphPlaceholderText: { color: colors.muted, fontSize: 10, fontWeight: '800', lineHeight: 16, textAlign: 'center', textTransform: 'uppercase' },
  resultGrid: { flexDirection: 'row', gap: spacing.sm },
  resultValue: { ...mobileFrame, flex: 1, minWidth: 0, gap: 2, backgroundColor: colors.ink, padding: spacing.sm },
  resultLabel: { color: colors.muted, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  resultNumber: { color: colors.white, fontSize: 30, fontWeight: '900', letterSpacing: -1.2, lineHeight: 34 },
  resultUnit: { color: colors.accent, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  resultMeta: { gap: spacing.xs },
  bodyCopy: { color: colors.muted, fontSize: 12, lineHeight: 19 },
  readOnly: { color: colors.silver, fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  emptyResult: { gap: spacing.xs, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.md },
  emptyResultTitle: { color: colors.white, fontSize: 14, fontWeight: '900', textTransform: 'uppercase' },
  disclaimer: { color: colors.mutedDark, fontSize: 10, lineHeight: 16 },
  buildCard: { ...mobileFrame, overflow: 'hidden', backgroundColor: colors.panel },
  buildCardWide: { flexDirection: 'row' },
  buildImageFrame: { width: '100%', aspectRatio: 16 / 10, overflow: 'hidden', backgroundColor: '#050505' },
  buildImageFrameWide: { width: '44%', aspectRatio: 1 },
  buildBody: { flex: 1, gap: spacing.md, padding: spacing.lg },
  buildTitle: { color: colors.white, fontSize: 18, fontWeight: '900', textTransform: 'uppercase' },
  stageList: { gap: spacing.sm },
  stage: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stageMark: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.mutedDark },
  stageMarkCurrent: { backgroundColor: colors.accent },
  stageCopy: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm },
  stageTitle: { flex: 1, color: colors.white, fontSize: 11, fontWeight: '800' },
  stageStatus: { color: colors.muted, fontSize: 9, fontWeight: '800', textTransform: 'uppercase' },
  actions: { gap: spacing.sm },
  pressed: { opacity: .72 },
});
