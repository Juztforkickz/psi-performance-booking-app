import { DIAGNOSTICS_DESCRIPTION } from '@/lib/diagnostics';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/ui';
import { colors, mobileFrame, spacing } from '@/constants/brand';
import { useResponsiveLayout } from '@/hooks/use-responsive-layout';
import { useBookingReview } from '@/hooks/use-booking-review';
import { formatAustralianDate, formatAustralianDateTime, formatIsoDate, monthCalendarWeeks } from '@/lib/australian-date';
import { useCustomerAccount } from '@/lib/customer-account-context';
import { CUSTOMER_AUTH } from '@/lib/customer-auth';
import { CUSTOMER_PREVIEW } from '@/lib/customer-preview';
import { useCustomerPreview } from '@/lib/customer-preview-context';
import { loadWorkshopWeather, normaliseDateOnly, type WeatherItem, type WorkshopWeather } from '@/lib/weather';
import type { BookingPaymentAttemptRow, BookingRequestRow, CustomerVehicleRow } from '@/lib/database.types';
import { displayMoney } from '@/lib/booking';
import { beginBookingPayment, openStripeCheckout, type BankTransferInstructions } from '@/lib/payments';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const SEPTEMBER_2026 = monthCalendarWeeks(2026, 9);

export default function BookingsScreen() {
  const router = useRouter();
  const { account, refreshAccount, status: accountStatus } = useCustomerAccount();
  const { prepareBookingVehicle, prepareBookingVehicleRecord, selectedVehicleId } = useCustomerPreview();
  const { compact, horizontalPadding } = useResponsiveLayout();
  const [bookingChooserOpen, setBookingChooserOpen] = useState(false);
  const [vehicleChooserOpen, setVehicleChooserOpen] = useState(false);
  const [pendingBookingType, setPendingBookingType] = useState<'service' | 'dyno' | 'diagnostics' | null>(null);
  const [workshopWeather, setWorkshopWeather] = useState<WorkshopWeather | null>(null);
  const [weatherError, setWeatherError] = useState(false);
  const [paymentBusyId, setPaymentBusyId] = useState<string | null>(null);
  const [paymentFeedback, setPaymentFeedback] = useState('');
  const [bankInstructions, setBankInstructions] = useState<BankTransferInstructions | null>(null);

  const privateAccountMode = CUSTOMER_AUTH.enabled;
  const displayBookings = (privateAccountMode
    ? (account?.bookings ?? []).map((booking) => secureBookingDisplay(booking, account?.vehicles ?? []))
    : CUSTOMER_PREVIEW.bookings.map(previewBookingDisplay))
    .filter((booking) => booking.state !== 'cancelled');
  const upcoming = displayBookings.filter((booking) => !['cancelled', 'completed'].includes(booking.state));
  const past = displayBookings.filter((booking) => booking.state === 'completed');
  const calendarBookings = displayBookings.filter((booking) => ['date_approved', 'confirmed'].includes(booking.state) && booking.date);
  const confirmedBooking = account?.bookings.find(booking => booking.state === 'confirmed' && !booking.archived_at);
  useBookingReview(confirmedBooking?.id ?? null, privateAccountMode && !REVIEW_ENVIRONMENT.enabled
    && accountStatus === 'ready' && !weatherError && !paymentBusyId && !paymentFeedback
    && !bankInstructions && !bookingChooserOpen && !vehicleChooserOpen);

  const openBooking = (type: 'service' | 'dyno' | 'diagnostics') => {
    setBookingChooserOpen(false);
    if (privateAccountMode) {
      const vehicles = account?.vehicles ?? [];
      if (!vehicles.length) {
        router.push('/garage');
        return;
      }
      if (vehicles.length === 1) {
        prepareBookingVehicleRecord(accountVehiclePreview(vehicles[0]));
      } else {
        setPendingBookingType(type);
        setVehicleChooserOpen(true);
        return;
      }
    } else {
      prepareBookingVehicle(selectedVehicleId);
    }
    router.push({ pathname: '/booking', params: { type } });
  };

  const openBookingWithVehicle = (type: 'service' | 'dyno' | 'diagnostics', vehicleId: string) => {
    const vehicle = account?.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) return;
    prepareBookingVehicleRecord(accountVehiclePreview(vehicle));
    setVehicleChooserOpen(false);
    setPendingBookingType(null);
    router.push({ pathname: '/booking', params: { type } });
  };

  const closeVehicleChooser = () => {
    setVehicleChooserOpen(false);
    setPendingBookingType(null);
  };

  const startPayment = async (bookingId: string, method: 'bank_transfer' | 'stripe') => {
    if (paymentBusyId || REVIEW_ENVIRONMENT.enabled) return;
    setPaymentBusyId(bookingId);
    setPaymentFeedback('');
    try {
      const result = await beginBookingPayment(bookingId, method);
      if (result.paymentMethod === 'stripe') {
        await openStripeCheckout(result);
        setPaymentFeedback('Stripe opened securely. Return here after payment and refresh your bookings.');
      } else {
        setBankInstructions(result);
      }
      refreshAccount();
    } catch (error) {
      const detail = error instanceof Error ? error.message : '';
      setPaymentFeedback(detail.includes('already_selected')
        ? 'A payment method is already active for this booking. Refresh to continue it.'
        : 'Payment setup is not available yet. Nothing was charged. Please contact PSI or try again later.');
    } finally {
      setPaymentBusyId(null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | null = null;
    const run = async () => {
      controller = new AbortController();
      try {
        const result = await loadWorkshopWeather(controller.signal);
        if (cancelled) return;
        setWorkshopWeather(result);
        setWeatherError(false);
      } catch {
        if (cancelled) return;
        setWorkshopWeather(null);
        setWeatherError(true);
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, []);

  useEffect(() => {
    if (!privateAccountMode) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshAccount();
    });
    return () => subscription.remove();
  }, [privateAccountMode, refreshAccount]);

  const weatherForDate = useMemo(() => {
    const weatherLookup = new Map<string, WeatherItem>();
    for (const day of workshopWeather?.nextSeven ?? []) {
      weatherLookup.set(day.date, day);
    }
    return (value: string | null) => {
      const date = normaliseDateOnly(value);
      return date ? weatherLookup.get(date) : null;
    };
  }, [workshopWeather]);

  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingHorizontal: horizontalPadding }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>Your PSI visits</Text>
            <Text maxFontSizeMultiplier={1.8} style={[styles.title, compact && styles.titleCompact]}>Bookings</Text>
          </View>
          <View accessibilityLabel={`${upcoming.length} upcoming bookings`} style={styles.countBadge}>
            <Text style={styles.countNumber}>{upcoming.length}</Text>
            <Text style={styles.countLabel}>Ahead</Text>
          </View>
        </View>

        <View accessibilityRole="alert" style={styles.previewNotice}>
          <Text style={styles.previewNoticeTitle}>Your bookings</Text>
          <Text style={styles.previewNoticeCopy}>
            {privateAccountMode
              ? accountStatus === 'ready'
                ? 'Only your requests and visits appear here. PSI workshop availability remains private.'
                : accountStatus === 'signed_out'
                  ? 'Sign in to see your requests and confirmed visits.'
                  : 'Loading your bookings…'
              : 'Example bookings are shown. Real accounts show only that customer’s visits.'}
          </Text>
        </View>
        {privateAccountMode ? (
          <Pressable accessibilityRole="button" onPress={refreshAccount} style={({ pressed }) => [styles.refreshButton, pressed && styles.pressed]}>
            <Ionicons color={colors.accent} name="refresh" size={17} />
            <Text style={styles.refreshText}>Refresh bookings</Text>
          </Pressable>
        ) : null}

        {privateAccountMode ? (
          <View style={styles.calendarCard}>
            <View style={styles.calendarHeader}>
              <View style={styles.calendarHeadingCopy}>
                <Text style={styles.calendarKicker}>Private visit calendar</Text>
                <Text style={styles.calendarTitle}>Approved PSI dates</Text>
              </View>
              <Ionicons color={colors.accent} name="calendar-clear-outline" size={24} />
            </View>
            {calendarBookings.length === 0 ? (
              <Text style={styles.calendarNote}>No approved dates yet. Requested dates stay pending until PSI confirms them.</Text>
            ) : calendarBookings.map((booking) => (
              <View key={booking.id} style={styles.privateCalendarRow}>
                <View style={styles.legendMark} />
                <View style={styles.privateCalendarCopy}>
                  <Text style={styles.bookingTitle}>{booking.service}</Text>
                  <Text style={styles.bookingDate}>{formatBookingDate(booking.date)}</Text>
                  <Text style={styles.bodyCopy}>{booking.vehicle}</Text>
                  {weatherForDate(booking.date) ? (
                    <Text style={styles.privateCalendarWeather}>
                      {`Forecast · ${weatherForDate(booking.date)?.temperatureMaxC ?? 0}° / ${weatherForDate(booking.date)?.temperatureMinC ?? 0}° · ${weatherForDate(booking.date)?.precipitationChance ?? 0}% rain`}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
            <Text style={styles.calendarNote}>Only your approved dates appear here.</Text>
          </View>
        ) : <View style={styles.calendarCard}>
          <View style={styles.calendarHeader}>
            <View style={styles.calendarHeadingCopy}>
              <Text style={styles.calendarKicker}>Example month</Text>
              <Text style={styles.calendarTitle}>September 2026</Text>
            </View>
            <Ionicons color={colors.accent} name="calendar-clear-outline" size={24} />
          </View>
          <View style={styles.weekRow}>
            {WEEKDAYS.map((day, index) => <Text key={`${day}-${index}`} style={styles.weekday}>{day}</Text>)}
          </View>
          <View>
            {SEPTEMBER_2026.map((week, weekIndex) => <View key={`week-${weekIndex}`} style={styles.weekRow}>
            {week.map((day, index) => {
              const appointment = day === 16;
              return (
                <View
                  accessibilityLabel={day ? `${day} September${appointment ? ', confirmed dyno tuning visit' : ''}` : undefined}
                  key={`${day ?? 'empty'}-${index}`}
                  style={[styles.dayCell, !day && styles.dayCellEmpty, appointment && styles.dayCellBooked]}
                >
                  {day ? <Text style={[styles.dayText, appointment && styles.dayTextBooked]}>{day}</Text> : null}
                  {appointment ? <View style={styles.dayDot} /> : null}
                </View>
              );
            })}
            </View>)}
          </View>
          <View style={styles.calendarLegend}>
            <View style={styles.legendMark} />
            <Text style={styles.legendText}>Your confirmed example visit</Text>
          </View>
          <Text style={styles.calendarNote}>The account calendar is a personal visit history—not an open PSI workshop calendar.</Text>
        </View>}

        <View style={styles.sectionHeading}>
          <View>
            <Text style={styles.sectionTitle}>Workshop weather</Text>
            <Text style={styles.weatherHeadingCopy}>Six-day outlook for PSI</Text>
          </View>
          <Ionicons color={colors.accent} name="partly-sunny-outline" size={24} />
        </View>
        {workshopWeather ? (
          <View style={styles.weatherStrip}>
            {workshopWeather.nextSeven.slice(0, 6).map((forecast, index) => (
              <View key={forecast.date} style={[styles.weatherDay, index === 0 && styles.weatherDayToday]}>
                <View style={styles.weatherDayTopline}>
                  <Text style={[styles.weatherDayLabel, index === 0 && styles.weatherDayLabelToday]}>
                    {index === 0 ? 'Today' : formatIsoDate(forecast.date, { weekday: 'short' }, forecast.date)}
                  </Text>
                  <Text style={styles.weatherDateText}>
                    {formatIsoDate(forecast.date, { day: '2-digit', month: '2-digit' }, forecast.date)}
                  </Text>
                </View>
                <Ionicons color={colors.accent} name={forecast.icon} size={26} />
                <Text style={styles.weatherDayLabel}>
                  {forecast.description}
                </Text>
                <Text style={styles.weatherTempText}>
                  {Math.round(forecast.temperatureMaxC)}° <Text style={styles.weatherMinText}>{Math.round(forecast.temperatureMinC)}°</Text>
                </Text>
                <View style={styles.weatherRainRow}>
                  <Ionicons color={colors.muted} name="water-outline" size={12} />
                  <Text style={styles.weatherRainText}>{forecast.precipitationChance}% rain</Text>
                </View>
              </View>
            ))}
          </View>
        ) : (
          <Text style={styles.weatherMissing}>{weatherError ? 'Weather forecast currently unavailable' : 'Loading weather forecast…'}</Text>
        )}

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>Coming up</Text>
          <Pressable accessibilityRole="button" onPress={() => setBookingChooserOpen(true)}>
            <Text style={styles.sectionAction}>+ Book ahead</Text>
          </Pressable>
        </View>
        <View style={styles.bookingList}>
          {upcoming.length === 0 ? <EmptyBookingState copy={privateAccountMode ? 'No active booking requests are currently shown.' : 'No example bookings are currently shown.'} /> : upcoming.map((booking) => (
            <BookingCard
              booking={booking}
              key={booking.id}
              onPayment={privateAccountMode && !REVIEW_ENVIRONMENT.enabled ? startPayment : undefined}
              paymentAttempt={(account?.paymentAttempts ?? []).find((attempt) =>
                attempt.booking_request_id === booking.id
                && ['creating', 'awaiting_payment', 'bank_transfer_pending', 'processing'].includes(attempt.state))}
              paymentBusy={paymentBusyId === booking.id}
            />
          ))}
          {paymentFeedback ? <Text accessibilityRole="alert" style={styles.paymentFeedback}>{paymentFeedback}</Text> : null}
        </View>

        <View style={styles.callout}>
          <Ionicons color={colors.accent} name="time-outline" size={28} />
          <View style={styles.calloutCopy}>
            <Text style={styles.calloutTitle}>Planning a future visit?</Text>
            <Text style={styles.bodyCopy}>Choose the type of work and your preferred date. PSI reviews the request before confirming a time or deposit.</Text>
          </View>
          <PrimaryButton label="Book ahead" onPress={() => setBookingChooserOpen(true)} />
        </View>

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>Visit history</Text>
          <Text style={styles.sectionMeta}>{privateAccountMode ? 'Private account' : 'Example'}</Text>
        </View>
        <View style={styles.bookingList}>
          {past.length === 0 ? <EmptyBookingState copy="No completed visits are currently shown." /> : past.map((booking) => <BookingCard booking={booking} key={booking.id} />)}
        </View>
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setBookingChooserOpen(false)}
        transparent
        visible={bookingChooserOpen}
      >
        <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={styles.modalSafeArea}>
          <ScrollView contentContainerStyle={styles.modalBackdrop} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityLabel="Close booking type chooser"
              accessibilityRole="button"
              onPress={() => setBookingChooserOpen(false)}
              style={StyleSheet.absoluteFill}
            />
            <View accessibilityViewIsModal style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderCopy}>
                <Text style={styles.eyebrow}>Book ahead</Text>
                <Text style={styles.modalTitle}>Where should PSI begin?</Text>
              </View>
              <Pressable
                accessibilityLabel="Close"
                accessibilityRole="button"
                onPress={() => setBookingChooserOpen(false)}
                style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
              >
                <Ionicons color={colors.white} name="close" size={24} />
              </Pressable>
            </View>
            <BookingChoice
              detail="Service, inspection and a clear vehicle report. From $423.50 AUD including GST."
              label="Service & Report"
              onPress={() => openBooking('service')}
            />
            <BookingChoice
              detail="Hub dyno calibration, testing and measured results. From $649.00 AUD including GST."
              label="Dyno Tuning"
              onPress={() => openBooking('dyno')}
            />
            <BookingChoice detail={DIAGNOSTICS_DESCRIPTION} label="Diagnostics & Repairs" onPress={() => openBooking('diagnostics')} />
            <Text style={styles.modalNote}>PSI reviews every preferred date before confirming work or requesting a deposit.</Text>
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal animationType="fade" onRequestClose={() => setBankInstructions(null)} transparent visible={Boolean(bankInstructions)}>
        <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={styles.modalSafeArea}>
          <ScrollView contentContainerStyle={styles.modalBackdrop} showsVerticalScrollIndicator={false}>
            <Pressable accessibilityLabel="Close bank transfer instructions" accessibilityRole="button" onPress={() => setBankInstructions(null)} style={StyleSheet.absoluteFill} />
            {bankInstructions ? (
              <View accessibilityViewIsModal style={styles.modalSheet}>
                <View style={styles.modalHeader}>
                  <View style={styles.modalHeaderCopy}>
                    <Text style={styles.eyebrow}>Bank transfer</Text>
                    <Text style={styles.modalTitle}>Deposit instructions</Text>
                  </View>
                  <Pressable accessibilityLabel="Close" accessibilityRole="button" onPress={() => setBankInstructions(null)} style={styles.closeButton}>
                    <Ionicons color={colors.white} name="close" size={24} />
                  </Pressable>
                </View>
                <View style={styles.bankDetails}>
                  <PaymentDetail label="Amount" value={displayMoney(bankInstructions.amountCents)} />
                  <PaymentDetail label="Account name" value={bankInstructions.bank.accountName} />
                  <PaymentDetail label="BSB" value={bankInstructions.bank.bsb} />
                  <PaymentDetail label="Account number" value={bankInstructions.bank.accountNumber} />
                  <PaymentDetail label="Required reference" value={bankInstructions.reference} />
                </View>
                <Text style={styles.modalNote}>Use the exact reference. Your booking stays unconfirmed until PSI matches the cleared transfer against its bank statement.</Text>
                <PrimaryButton label="Done" onPress={() => setBankInstructions(null)} />
              </View>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      <Modal
        animationType="fade"
        onRequestClose={closeVehicleChooser}
        transparent
        visible={vehicleChooserOpen}
      >
        <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={styles.modalSafeArea}>
          <ScrollView contentContainerStyle={styles.modalBackdrop} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityLabel="Close vehicle chooser"
              accessibilityRole="button"
              onPress={closeVehicleChooser}
              style={StyleSheet.absoluteFill}
            />
            <View accessibilityViewIsModal style={styles.modalSheet}>
              <View style={styles.modalHeader}>
                <View style={styles.modalHeaderCopy}>
                  <Text style={styles.eyebrow}>Choose vehicle</Text>
                  <Text style={styles.modalTitle}>Select a saved vehicle</Text>
                </View>
                <Pressable
                  accessibilityLabel="Close"
                  accessibilityRole="button"
                  onPress={closeVehicleChooser}
                  style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
                >
                  <Ionicons color={colors.white} name="close" size={24} />
                </Pressable>
              </View>
              {(account?.vehicles ?? []).map((vehicle) => {
                return (
                  <Pressable
                    accessibilityLabel={`${vehicle.year} ${vehicle.make} ${vehicle.model}`}
                    accessibilityRole="button"
                    key={vehicle.id}
                    onPress={() => pendingBookingType && openBookingWithVehicle(pendingBookingType, vehicle.id)}
                    style={({ pressed }) => [
                      styles.vehicleChoice,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.vehicleChoiceCopy}>
                      <Text style={styles.vehicleChoiceTitle}>
                        {vehicle.year} {vehicle.make} {vehicle.model}
                      </Text>
                      <Text style={styles.vehicleChoiceMeta}>
                        {vehicle.registration}
                      </Text>
                    </View>
                    <Ionicons
                      color={colors.silver}
                      name="chevron-forward"
                      size={22}
                    />
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

type BookingDisplay = {
  date: string | null;
  id: string;
  reference: string;
  service: string;
  staffNote: string | null;
  state: BookingRequestRow['state'];
  vehicle: string;
};

function BookingCard({ booking, onPayment, paymentAttempt, paymentBusy }: { booking: BookingDisplay; onPayment?: (bookingId: string, method: 'bank_transfer' | 'stripe') => void; paymentAttempt?: BookingPaymentAttemptRow; paymentBusy?: boolean }) {
  const confirmed = booking.state === 'confirmed';
  const statusLabel = bookingStatusLabel(booking.state);
  const icon = booking.service === 'Dyno Tuning' ? 'speedometer-outline' : 'construct-outline';

  return (
    <View style={styles.bookingCard}>
      <View style={[styles.bookingIcon, confirmed && styles.bookingIconActive]}>
        <Ionicons color={confirmed ? colors.ink : colors.accent} name={icon} size={24} />
      </View>
      <View style={styles.bookingCopy}>
        <View style={styles.bookingTopline}>
          <Text style={styles.bookingStatus}>{statusLabel}</Text>
          <Text style={styles.bookingRef}>{booking.reference}</Text>
        </View>
        <Text style={styles.bookingTitle}>{booking.service}</Text>
        <Text style={styles.bodyCopy}>{booking.vehicle}</Text>
        <Text style={styles.bookingDate}>{booking.date ? formatBookingDate(booking.date) : 'Preferred date awaits PSI review'}</Text>
        {booking.staffNote ? <Text style={styles.bookingStaffNote}>PSI note · {booking.staffNote}</Text> : null}
        {booking.state === 'date_proposed' ? <Text style={styles.paymentPrompt}>PSI has suggested this date. Contact the workshop to agree on it. PSI will then approve the date and request your deposit.</Text> : null}
        {booking.state === 'date_approved' && onPayment ? (
          <View style={styles.paymentActions}>
            <Text style={styles.paymentPrompt}>{paymentAttempt?.payment_method === 'bank_transfer'
              ? 'Bank transfer is pending PSI verification. Your booking is not confirmed yet.'
              : paymentAttempt?.payment_method === 'stripe'
                ? 'Your secure Stripe checkout is ready. The booking confirms only after Stripe verifies payment.'
                : `Choose how to pay the approved ${displayMoney(booking.service === 'Dyno Tuning' ? 30_000 : 10_000)} deposit.`}</Text>
            {paymentBusy ? <ActivityIndicator color={colors.accent} /> : (
              paymentAttempt?.payment_method === 'bank_transfer'
                ? <PrimaryButton label="View bank transfer details" onPress={() => onPayment(booking.id, 'bank_transfer')} variant="outline" />
                : paymentAttempt?.payment_method === 'stripe'
                  ? <PrimaryButton label="Resume secure checkout" onPress={() => onPayment(booking.id, 'stripe')} />
                  : <>
                      <PrimaryButton label="Card / Apple Pay / Google Pay" onPress={() => onPayment(booking.id, 'stripe')} />
                      <PrimaryButton label="Bank transfer" onPress={() => onPayment(booking.id, 'bank_transfer')} variant="outline" />
                    </>
            )}
          </View>
        ) : null}
      </View>
      <Ionicons color={colors.muted} name="chevron-forward" size={18} />
    </View>
  );
}

function PaymentDetail({ label, value }: { label: string; value: string }) {
  return <View style={styles.paymentDetail}><Text style={styles.paymentDetailLabel}>{label}</Text><Text selectable style={styles.paymentDetailValue}>{value}</Text></View>;
}

function EmptyBookingState({ copy }: { copy: string }) {
  return <View style={styles.emptyBooking}><Text style={styles.calendarNote}>{copy}</Text></View>;
}

function secureBookingDisplay(booking: BookingRequestRow, vehicles: CustomerVehicleRow[]): BookingDisplay {
  const vehicle = vehicles.find((item) => item.id === booking.vehicle_id);
  return {
    date: booking.approved_date ?? booking.preferred_date,
    id: booking.id,
    reference: `PSI-${booking.id.slice(0, 8).toUpperCase()}`,
    service: booking.booking_type === 'diagnostics' ? 'Diagnostics & Repairs' : booking.booking_type === 'dyno' ? 'Dyno Tuning' : 'Service & Report',
    staffNote: booking.staff_note,
    state: booking.state,
    vehicle: vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model} · ${vehicle.registration}` : 'Vehicle record unavailable',
  };
}

function previewBookingDisplay(booking: (typeof CUSTOMER_PREVIEW.bookings)[number]): BookingDisplay {
  const vehicle = CUSTOMER_PREVIEW.vehicles.find((item) => item.id === booking.vehicleId);
  return {
    date: booking.scheduledFor,
    id: booking.id,
    reference: booking.reference,
    service: booking.service,
    staffNote: null,
    state: booking.status === 'awaiting_psi_review' ? 'pending_staff_review' : booking.status,
    vehicle: vehicle ? `${vehicle.year} ${vehicle.make} ${vehicle.model}` : 'Vehicle',
  };
}

function accountVehiclePreview(vehicle: CustomerVehicleRow) {
  return {
    id: vehicle.id,
    isPrimary: vehicle.is_primary,
    lastVisit: null,
    make: vehicle.make,
    model: vehicle.model,
    nextDue: null,
    odometerKm: vehicle.odometer_km,
    registration: vehicle.registration,
    vinLastFour: vehicle.vin_last_four,
    year: vehicle.year,
  };
}

function bookingStatusLabel(state: BookingRequestRow['state']) {
  if (state === 'pending_staff_review') return 'PSI review';
  if (state === 'date_proposed') return 'PSI proposed date';
  if (state === 'date_approved') return 'Date approved · deposit not paid';
  if (state === 'confirmed') return 'Confirmed';
  if (state === 'completed') return 'Completed';
  return 'Cancelled';
}

function BookingChoice({
  detail,
  label,
  onPress,
}: {
  detail: string;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityHint={detail}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.bookingChoice, pressed && styles.pressed]}
    >
      <View style={styles.bookingChoiceCopy}>
        <Text style={styles.bookingChoiceTitle}>{label}</Text>
        <Text style={styles.bookingChoiceDetail}>{detail}</Text>
      </View>
      <Ionicons color={colors.accent} name="arrow-forward" size={22} />
    </Pressable>
  );
}

function formatBookingDate(value: string | null) {
  if (!value) return 'Preferred date awaits PSI review';
  return value.length === 10 ? formatAustralianDate(value) : formatAustralianDateTime(value);
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'transparent' },
  scroll: { width: '100%', maxWidth: 880, alignSelf: 'center', gap: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xxl },
  header: { minHeight: 68, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  headerCopy: { flex: 1, gap: spacing.xs },
  eyebrow: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1.3, textTransform: 'uppercase' },
  title: { color: colors.white, fontSize: 39, fontWeight: '900', letterSpacing: -1.5, lineHeight: 41, textTransform: 'uppercase' },
  titleCompact: { fontSize: 33, lineHeight: 35 },
  countBadge: { ...mobileFrame, minWidth: 64, alignItems: 'center', backgroundColor: colors.silver, padding: spacing.sm },
  countNumber: { color: colors.ink, fontSize: 21, fontWeight: '900', lineHeight: 23 },
  countLabel: { color: colors.ink, fontSize: 8, fontWeight: '900', textTransform: 'uppercase' },
  previewNotice: { ...mobileFrame, gap: spacing.xs, backgroundColor: colors.noticeSurface, padding: spacing.md },
  previewNoticeTitle: { color: colors.onNotice, fontSize: 11, fontWeight: '900', letterSpacing: 1, textTransform: 'uppercase' },
  previewNoticeCopy: { color: colors.onNoticeMuted, fontSize: 11, lineHeight: 17 },
  refreshButton: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: spacing.xs, paddingVertical: spacing.xs },
  refreshText: { color: colors.accent, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  calendarCard: { ...mobileFrame, gap: spacing.md, backgroundColor: colors.panel, padding: spacing.md },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  calendarHeadingCopy: { gap: 2 },
  calendarKicker: { color: colors.accent, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  calendarTitle: { color: colors.white, fontSize: 18, fontWeight: '900', textTransform: 'uppercase' },
  weekRow: { flexDirection: 'row' },
  weekday: { flex: 1, minWidth: 0, color: colors.muted, fontSize: 9, fontWeight: '900', textAlign: 'center' },
  dayCell: { flex: 1, minWidth: 0, aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line, backgroundColor: colors.inkSoft },
  dayCellEmpty: { borderColor: 'transparent', backgroundColor: 'transparent' },
  dayCellBooked: { borderWidth: 3, borderColor: colors.white, backgroundColor: colors.silver },
  dayText: { color: colors.silver, fontSize: 11, fontWeight: '800' },
  dayTextBooked: { color: colors.ink, fontWeight: '900' },
  dayDot: { position: 'absolute', bottom: 5, width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accentDark },
  calendarLegend: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  privateCalendarRow: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', gap: spacing.sm, paddingTop: spacing.sm },
  privateCalendarCopy: { flex: 1, gap: 2 },
  privateCalendarWeather: { color: colors.muted, fontSize: 10, lineHeight: 15 },
  legendMark: { width: 11, height: 11, borderRadius: 2, backgroundColor: colors.silver },
  legendText: { color: colors.silver, fontSize: 10, fontWeight: '700' },
  calendarNote: { color: colors.mutedDark, fontSize: 10, lineHeight: 15 },
  weatherHeadingCopy: { marginTop: 3, color: colors.muted, fontSize: 9, fontWeight: '800', textTransform: 'uppercase' },
  weatherStrip: { ...mobileFrame, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, backgroundColor: colors.panel, padding: spacing.sm },
  weatherDay: { borderRadius: 18, width: '30%', minWidth: 92, flexGrow: 1, alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.inkSoft, padding: spacing.sm },
  weatherDayToday: { borderColor: colors.accent, backgroundColor: 'rgba(101,207,248,.08)' },
  weatherDayTopline: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  weatherDayLabel: { color: colors.silver, fontSize: 9, fontWeight: '900', textAlign: 'center', textTransform: 'uppercase' },
  weatherDayLabelToday: { color: colors.accent },
  weatherDateText: { color: colors.muted, fontSize: 8, fontWeight: '800' },
  weatherTempText: { color: colors.white, fontSize: 14, fontWeight: '900' },
  weatherMinText: { color: colors.muted, fontSize: 10, fontWeight: '800' },
  weatherRainRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  weatherRainText: { color: colors.muted, fontSize: 8, fontWeight: '800' },
  weatherMissing: { color: colors.mutedDark, fontSize: 10, fontStyle: 'italic' },
  sectionHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.md, marginTop: spacing.sm },
  sectionTitle: { color: colors.white, fontSize: 15, fontWeight: '900', letterSpacing: .8, textTransform: 'uppercase' },
  sectionAction: { color: colors.accent, fontSize: 10, fontWeight: '900', textTransform: 'uppercase' },
  sectionMeta: { color: colors.muted, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  bookingList: { gap: spacing.sm },
  bookingCard: { ...mobileFrame, minHeight: 118, flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.panel, padding: spacing.md },
  bookingIcon: { ...mobileFrame, width: 48, height: 48, flexShrink: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink },
  bookingIconActive: { backgroundColor: colors.silver },
  bookingCopy: { flex: 1, minWidth: 0, gap: 3 },
  bookingTopline: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.xs },
  bookingStatus: { color: colors.accent, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  bookingRef: { color: colors.mutedDark, fontSize: 8, fontWeight: '800' },
  bookingTitle: { color: colors.white, fontSize: 15, fontWeight: '900', textTransform: 'uppercase' },
  bodyCopy: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  bookingDate: { color: colors.silver, fontSize: 10, fontWeight: '800' },
  bookingStaffNote: { color: colors.muted, fontSize: 10, lineHeight: 15, marginTop: 2 },
  paymentActions: { gap: spacing.sm, marginTop: spacing.sm },
  paymentPrompt: { color: colors.silver, fontSize: 11, lineHeight: 17 },
  paymentFeedback: { color: colors.accent, fontSize: 11, fontWeight: '800', lineHeight: 17 },
  bankDetails: { gap: spacing.sm },
  paymentDetail: { borderBottomColor: colors.mutedDark, borderBottomWidth: 1, gap: 3, paddingBottom: spacing.sm },
  paymentDetailLabel: { color: colors.muted, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  paymentDetailValue: { color: colors.white, fontSize: 16, fontWeight: '900' },
  emptyBooking: { ...mobileFrame, backgroundColor: colors.panel, padding: spacing.md },
  callout: { ...mobileFrame, gap: spacing.md, backgroundColor: colors.inkSoft, padding: spacing.lg },
  calloutCopy: { gap: spacing.xs },
  calloutTitle: { color: colors.white, fontSize: 18, fontWeight: '900', textTransform: 'uppercase' },
  modalSafeArea: { flex: 1, backgroundColor: 'rgba(0,0,0,.82)' },
  modalBackdrop: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  modalSheet: { ...mobileFrame, zIndex: 1, width: '100%', maxWidth: 560, gap: spacing.md, backgroundColor: colors.inkSoft, padding: spacing.lg },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md },
  modalHeaderCopy: { flex: 1, gap: spacing.xs },
  modalTitle: { color: colors.white, fontSize: 24, fontWeight: '900', lineHeight: 28, textTransform: 'uppercase' },
  closeButton: { ...mobileFrame, width: 44, height: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink },
  bookingChoice: { ...mobileFrame, minHeight: 98, flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.panel, padding: spacing.md },
  bookingChoiceCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  bookingChoiceTitle: { color: colors.white, fontSize: 16, fontWeight: '900', textTransform: 'uppercase' },
  bookingChoiceDetail: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  vehicleChoice: { ...mobileFrame, minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.panel, padding: spacing.md },
  vehicleChoiceCopy: { flex: 1, minWidth: 0, gap: 3 },
  vehicleChoiceTitle: { color: colors.white, fontSize: 14, fontWeight: '900', textTransform: 'uppercase' },
  vehicleChoiceMeta: { color: colors.muted, fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  modalNote: { color: colors.muted, fontSize: 10, lineHeight: 16 },
  pressed: { opacity: .72 },
});
