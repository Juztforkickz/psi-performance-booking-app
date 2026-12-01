import { DIAGNOSTICS_DESCRIPTION } from '@/lib/diagnostics';
import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useFonts } from 'expo-font';
import { type Href, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandRail } from '@/components/brand-rail';
import { DashboardTile } from '@/components/dashboard-tile';
import { RewardsTile } from '@/components/rewards-tile';
import { FirstRunIntro } from '@/components/first-run-intro';
import { PrimaryButton } from '@/components/ui';
import { useGarageArtwork } from '@/components/garage-artwork-picker';
import { useCustomerAccount } from '@/lib/customer-account-context';
import { colors, contact, mobileFrame, spacing } from '@/constants/brand';
import { useCustomerProfilePhotoUri } from '@/hooks/use-customer-profile-photo-uri';
import { useProfileDoubleTap } from '@/hooks/use-profile-double-tap';
import { useGarageStartupArtwork } from '@/hooks/use-private-garage-artwork';
import { useResponsiveLayout } from '@/hooks/use-responsive-layout';
import { formatIsoDate } from '@/lib/australian-date';
import { useCustomerPreview } from '@/lib/customer-preview-context';
import {
  HOME_TILE_IDS,
  type HomeTileId,
  useHomeShortcutPreferences,
  visibleHomeTileGroups,
} from '@/lib/home-shortcut-preferences';
import { customerProfileComplete } from '@/lib/customer-access';
import { useCustomerAuth } from '@/lib/customer-auth-context';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';
import { loadWorkshopWeather, type WorkshopWeather } from '@/lib/weather';
import { SUPABASE_CONNECTION } from '@/lib/supabase';
import { useThemePreference } from '@/lib/theme-preference';

const DASHBOARD_TILES = {
  garage: require('../../../assets/images/dashboard/tile-my-garage-blue-silver.jpg'),
  bookings: require('../../../assets/images/dashboard/tile-my-bookings-blue-silver.jpg'),
  bookAhead: require('../../../assets/images/dashboard/tile-book-ahead-blue-silver.jpg'),
  alerts: require('../../../assets/images/dashboard/tile-alerts-blue-silver.jpg'),
  dyno: require('../../../assets/images/dashboard/tile-hub-dyno-blue-silver.jpg'),
  reports: require('../../../assets/images/dashboard/tile-vehicle-reports-blue-silver.jpg'),
  psiEvents: require('../../../assets/images/dashboard/tile-events-blue-silver-v2.jpg'),
  planBuild: require('../../../assets/images/dashboard/tile-plan-build-blue-silver.jpg'),
  trustedPartners: require('../../../assets/images/dashboard/tile-trusted-partners-blue-silver.jpg'),
  customerCarsForSale: require('../../../assets/images/dashboard/tile-customer-cars-for-sale-blue-silver.jpg'),
  performancePlus: require('../../../assets/images/dashboard/tile-performance-plus-symbol-blue-silver.jpg'),
} as const;

const HOME_TILE_LABELS: Readonly<Record<HomeTileId, string>> = {
  garage: 'My Garage',
  bookings: 'My Bookings',
  'book-ahead': 'Book Ahead',
  alerts: 'Settings & Notifications',
  dyno: 'Dyno Tuning',
  reports: 'Vehicle Reports',
  'psi-events': 'PSI Events',
  'plan-build': 'Plan & Build',
  'trusted-partners': 'Trusted Partners',
  'customer-cars-for-sale': 'Customer Cars for Sale',
  'performance-plus': 'Performance+',
  rewards: 'PSI Rewards',
};

const HOME_DISCOVERY_LINKS = [
  { id: 'rewards', label: 'PSI Rewards', icon: 'gift-outline', href: '/rewards' },
  { id: 'psi-events', label: 'Events', icon: 'calendar-outline', href: '/events' },
  { id: 'customer-cars-for-sale', label: 'Cars for Sale', icon: 'car-sport-outline', href: '/customer-cars-for-sale' },
  { id: 'trusted-partners', label: 'Trusted Partners', icon: 'people-outline', href: '/trusted-partners' },
] as const;

const PSI_PROMISES = [
  { index: '01', title: 'Protect', copy: 'Start with the health, safety and reliability of the complete vehicle.' },
  { index: '02', title: 'Build', copy: 'Plan the right upgrades around your goals and how you actually use the car.' },
  { index: '03', title: 'Together', copy: 'PSI listens, explains and shapes the project with you.' },
] as const;

export default function CustomerHomeScreen() {
  const router = useRouter();
  const auth = useCustomerAuth();
  const { prepareBookingVehicle, prepareBookingVehicleRecord, selectedVehicleId } = useCustomerPreview();
  const { account: garageAccount, status: garageStatus } = useCustomerAccount();
  const { display: startupGarageDisplay } = useGarageStartupArtwork();
  const selectedAccountVehicle = garageAccount?.vehicles.find((vehicle) => vehicle.is_primary)
    ?? garageAccount?.vehicles[0];
  const homeVehicleId = selectedAccountVehicle?.id ?? startupGarageDisplay?.vehicleId ?? selectedVehicleId;
  const homeArtworkId = garageAccount
    ? garageAccount.vehicleDisplayPreferences.find((preference) => preference.vehicle_id === homeVehicleId)?.illustration_id ?? 'porsche'
    : startupGarageDisplay?.illustrationId;
  const garageArtwork = useGarageArtwork(homeVehicleId, homeArtworkId);
  const { compact, horizontalPadding, largeText, tablet, width } = useResponsiveLayout();
  const { activeTheme, theme } = useThemePreference();
  const [contactIconFontsLoaded] = useFonts({
    ionicons: require('../../../assets/fonts/Ionicons.ttf'),
    'material-community': require('../../../assets/fonts/MaterialCommunityIcons.ttf'),
  });
  const [bookingChooserOpen, setBookingChooserOpen] = useState(false);
  const [shortcutChooserOpen, setShortcutChooserOpen] = useState(false);
  const [weather, setWeather] = useState<WorkshopWeather | null>(null);
  const [weatherError, setWeatherError] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const profilePhotoUri = useCustomerProfilePhotoUri();
  const ownerProfileShortcut = auth.status === 'signed_in' && auth.user?.email?.toLowerCase() === 'matt@psiperformance.com.au';
  const pressProfile = useProfileDoubleTap(() => router.push('/account'), () => router.push('/staff'), ownerProfileShortcut);
  const { ready: shortcutsReady, resetShortcuts, retrySave, saveError: shortcutSaveError, shortcutIds, toggleShortcut } = useHomeShortcutPreferences();
  const homeTileGroups = visibleHomeTileGroups(shortcutIds);
  const threeColumns = tablet && width >= 780 && !largeText;
  const privateAccountMode = SUPABASE_CONNECTION.authEnabled;
  const currentHour = currentTime.getHours();
  const greeting = currentHour < 12 ? 'Good morning' : currentHour < 17 ? 'Good afternoon' : 'Good evening';

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const openBooking = (type: 'service' | 'dyno' | 'diagnostics') => {
    setBookingChooserOpen(false);
    if (selectedAccountVehicle) {
      prepareBookingVehicleRecord({
        id: selectedAccountVehicle.id,
        isPrimary: selectedAccountVehicle.is_primary,
        lastVisit: null,
        make: selectedAccountVehicle.make,
        model: selectedAccountVehicle.model,
        nextDue: null,
        odometerKm: selectedAccountVehicle.odometer_km,
        registration: selectedAccountVehicle.registration,
        vinLastFour: selectedAccountVehicle.vin_last_four,
        year: selectedAccountVehicle.year,
      });
    } else {
      prepareBookingVehicle(selectedVehicleId);
    }
    router.push({ pathname: '/booking', params: { type } });
  };

  useEffect(() => {
    let cancelled = false;
    let controller: AbortController | null = null;

    const run = async () => {
      controller = new AbortController();
      try {
        const result = await loadWorkshopWeather(controller.signal);
        if (cancelled) return;
        setWeather(result);
        setWeatherError(false);
      } catch {
        if (cancelled) return;
        setWeather(null);
        setWeatherError(true);
      }
    };

    void run();
    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, []);

  const renderHomeTile = (id: HomeTileId) => {
    switch (id) {
      case 'rewards': return <RewardsTile />;
      case 'garage':
        return (
          <DashboardTile
            accessibilityHint="Opens vehicle selection, photos, results and history"
            image={garageArtwork.art.preview}
            imageResizeMode={garageArtwork.art.previewResizeMode}
            imageStyle={styles.garageTileImage}
            label="My Garage"
            onPress={() => router.push('/garage')}
          />
        );
      case 'bookings':
        return (
          <DashboardTile
            accessibilityHint="Opens your own upcoming and past visits"
            image={DASHBOARD_TILES.bookings}
            imageStyle={styles.lowerTileImage}
            label="My Bookings"
            onPress={() => router.push('/bookings')}
          />
        );
      case 'book-ahead':
        return (
          <DashboardTile
            accessibilityHint="Choose a service or dyno request for a future date"
            image={DASHBOARD_TILES.bookAhead}
            imageStyle={styles.lowerRequestedTileImage}
            label="Book Ahead"
            onPress={() => setBookingChooserOpen(true)}
          />
        );
      case 'alerts':
        return (
          <DashboardTile
            accessibilityHint="Opens settings, booking updates and reminders"
            image={DASHBOARD_TILES.alerts}
            imageStyle={styles.lowerTileImage}
            label="Settings & Notifications"
            onPress={() => router.push('/alerts')}
          />
        );
      case 'dyno':
        return (
          <DashboardTile
            accessibilityHint="Starts the existing approval-first dyno tuning request"
            image={DASHBOARD_TILES.dyno}
            imageStyle={styles.lowerTileImage}
            label="Dyno Tuning"
            onPress={() => openBooking('dyno')}
          />
        );
      case 'reports':
        return (
          <DashboardTile
            accessibilityHint="Opens vehicle history, dyno results, repairs and invoices"
            image={DASHBOARD_TILES.reports}
            imageStyle={styles.lowerRequestedTileImage}
            label="Vehicle Reports"
            onPress={() => router.push('/vehicle-reports')}
          />
        );
      case 'psi-events':
        return (
          <DashboardTile
            accessibilityHint="Opens upcoming PSI workshop events and reminders"
            image={DASHBOARD_TILES.psiEvents}
            imageStyle={styles.raiseEventsTileImage}
            label="PSI Events"
            onPress={() => router.push('/events' as Href)}
          />
        );
      case 'plan-build':
        return (
          <DashboardTile
            accessibilityHint="Open the build brief template and official PSI parts links"
            image={DASHBOARD_TILES.planBuild}
            imageStyle={styles.lowerPlanBuildTileImage}
            label="Plan & Build"
            onPress={() => router.push('/parts')}
          />
        );
      case 'trusted-partners':
        return (
          <DashboardTile
            accessibilityHint="Opens PSI's directory of independent automotive specialists"
            image={DASHBOARD_TILES.trustedPartners}
            label="Trusted Partners"
            onPress={() => router.push('/trusted-partners')}
          />
        );
      case 'customer-cars-for-sale':
        return (
          <DashboardTile
            accessibilityHint="Opens PSI-cared-for vehicles currently listed by their owners"
            cornerBadge="$"
            image={DASHBOARD_TILES.customerCarsForSale}
            imageStyle={styles.customerCarsTileImage}
            label="Customer Cars for Sale"
            onPress={() => router.push('/customer-cars-for-sale' as Href)}
          />
        );
      case 'performance-plus':
        return (
          <DashboardTile
            accessibilityHint="Opens Performance Plus vehicle vault access and subscription options"
            image={DASHBOARD_TILES.performancePlus}
            imageStyle={styles.performancePlusTileImage}
            label="Performance+"
            onPress={() => router.push({ pathname: '/performance-plus', params: homeVehicleId ? { vehicleId: homeVehicleId, entry: 'home' } : { entry: 'home' } })}
          />
        );
    }
  };

  return (
    <SafeAreaView edges={['top', 'right', 'left']} style={styles.screen}>
      <FirstRunIntro eligible={auth.status === 'signed_out' || auth.status === 'disabled' || (garageStatus === 'ready' && garageAccount?.vehicles.length === 0)} />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingHorizontal: horizontalPadding }]}
        showsVerticalScrollIndicator={false}
      >
        {auth.status !== 'loading' && auth.status !== 'signed_in' && !REVIEW_ENVIRONMENT.enabled ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.demoBanner,
              compact && styles.compactFrame,
              { backgroundColor: theme.surface, borderColor: theme.frame },
            ]}
          >
            <Text style={[styles.demoTitle, { color: theme.text }]}>Welcome to PSI</Text>
            <Text style={[styles.demoCopy, { color: theme.textMuted }]}>Browse our services, or create your profile to book and manage your vehicles.</Text>
            <PrimaryButton label="Create account or sign in" onPress={() => router.push('/account')} />
            <PrimaryButton label="Try demonstration" variant="outline" onPress={() => router.push('/demonstration' as Href)} />
          </View>
        ) : null}

        <View style={styles.header}>
          <Image
            accessibilityIgnoresInvertColors
            accessibilityLabel="PSI Performance"
            resizeMode="contain"
            source={require('../../../assets/images/psi-logo.png')}
            style={[styles.logo, compact && styles.logoCompact, { tintColor: theme.text }]}
          />
          <View style={[styles.homeWeather, compact && styles.homeWeatherCompact]}>
            {weather ? (
              <>
                <Ionicons color={theme.accent} name={weather.current.icon} size={18} />
                <View style={styles.homeWeatherCopy}>
                  <Text style={[styles.homeWeatherTemp, { color: theme.text }]}>{weather.current.temperatureC}°C</Text>
                  <Text style={[styles.homeWeatherDate, { color: theme.textMuted }]}>{formatIsoDate(weather.current.date, { weekday: 'long', day: 'numeric', month: 'long' }, weather.current.date)}</Text>
                </View>
              </>
            ) : (
              <Text style={[styles.homeWeatherError, { color: theme.textMuted }]}>{weatherError ? 'Weather unavailable' : 'Loading weather...'}</Text>
            )}
          </View>
          <Pressable
            accessibilityHint={ownerProfileShortcut ? 'Tap to open your profile. Tap twice quickly to enter the PSI portal.' : 'Opens passwordless customer account access'}
            accessibilityLabel="Customer account"
            accessibilityRole="button"
            onPress={pressProfile}
            style={({ pressed }) => [
              styles.accountButton,
              pressed && styles.pressed,
              {
                borderColor: theme.frame,
                backgroundColor: activeTheme === 'dark' ? colors.white : theme.frame,
              },
            ]}
          >
            {profilePhotoUri ? (
              <Image
                accessibilityIgnoresInvertColors
                accessibilityLabel="Your profile photo"
                resizeMode="cover"
                source={{ uri: profilePhotoUri }}
                style={styles.accountPhoto}
              />
            ) : (
              <Ionicons color={activeTheme === 'dark' ? colors.ink : theme.textInverse} name="person" size={20} />
            )}
          </Pressable>
        </View>

        <View accessibilityLabel="Explore PSI" style={styles.discoveryGrid}>
          {HOME_DISCOVERY_LINKS.filter(link => shortcutIds.includes(link.id)).map(link => <Pressable
            key={link.id}
            accessibilityRole="button"
            accessibilityLabel={link.label}
            onPress={() => router.push(link.href)}
            style={({ pressed }) => [styles.discoveryLink, { backgroundColor: theme.surface, borderColor: theme.accent }, pressed && styles.pressed]}
          >
            <Ionicons name={link.icon} size={23} color={theme.accent} />
            <Text style={[styles.discoveryLabel, { color: theme.text }]}>{link.label}</Text>
          </Pressable>)}
        </View>

        {/* Only the approved 941 x 600 hero region is visible. The source artwork's
            lower mockup tiles stay clipped; every real destination remains below. */}
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.heroFrame}>
          <Image
            accessible={false}
            accessibilityIgnoresInvertColors
            resizeMode="contain"
            source={require('../../../assets/images/ambient/home-art.png')}
            style={styles.heroArtwork}
          />
        </View>

        <View style={styles.intro}>
          <Text style={[styles.eyebrow, { color: activeTheme === 'dark' ? colors.accent : theme.accent }]}>
            {greeting} · Your PSI garage
          </Text>
          <Text maxFontSizeMultiplier={1.8} style={[styles.title, compact && styles.titleCompact, { color: theme.text }]}>Your PSI app.</Text>
          <Text style={[styles.lead, { color: theme.textMuted }]}>Your vehicle, visits, results and next plan in one place.</Text>
        </View>

        <View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>Your shortcuts</Text>
          <Pressable
            accessibilityHint="Choose which tiles appear on Home"
            accessibilityLabel="Customise Home shortcuts"
            accessibilityRole="button"
            disabled={!shortcutsReady}
            onPress={() => customerProfileComplete(garageAccount?.profile) ? setShortcutChooserOpen(true) : router.push({ pathname: '/account', params: { returnTo: '/' } })}
            style={({ pressed }) => [
              styles.shortcutButton,
              { borderColor: theme.accent, backgroundColor: activeTheme === 'dark' ? theme.surfaceRaised : theme.surface },
              pressed && styles.pressed,
            ]}
          >
            <Ionicons color={theme.accent} name="options-outline" size={16} />
            <Text style={[styles.shortcutButtonText, { color: activeTheme === 'dark' ? theme.accent : theme.accentAlt }]}>Customise</Text>
          </Pressable>
        </View>
        {!privateAccountMode ? <Pressable accessibilityRole="button" accessibilityLabel="Preview workshop portal" onPress={() => router.push('/portal-preview')} style={({ pressed }) => [styles.portalPreviewLink, { backgroundColor: theme.surface, borderColor: theme.accent }, pressed && styles.pressed]}>
          <Ionicons name="construct-outline" size={22} color={theme.accent} />
          <View style={{ flex: 1 }}><Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>Preview workshop portal</Text><Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }}>Explore the new layout with sample records</Text></View>
          <Ionicons name="chevron-forward" size={18} color={theme.accent} />
        </Pressable> : null}
        <View style={styles.tileGrid}>
          {homeTileGroups.shortcuts.map((id) => (
            <TileCell key={id} threeColumns={threeColumns}>
              {renderHomeTile(id)}
            </TileCell>
          ))}
        </View>

        {shortcutIds.length === 0 ? <Text style={[styles.shortcutNotice, { color: theme.textMuted }]}>No Home tiles selected. Tap Customise to add them.</Text> : null}
        {shortcutSaveError ? <View accessibilityRole="alert"><Text style={{ color: theme.textMuted }}>Your selection is shown, but could not be saved on this device.</Text><PrimaryButton label="Retry saving Home tiles" onPress={retrySave} variant="outline" /></View> : null}

        {homeTileGroups.workshop.length ? <><View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>Workshop</Text>
        </View>
        <View style={styles.tileGrid}>
          {homeTileGroups.workshop.map(id => <TileCell key={id} threeColumns={threeColumns}>{renderHomeTile(id)}</TileCell>)}
        </View></> : null}

        <View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>The PSI standard</Text>
        </View>
        <View style={[styles.standardPanel, { borderColor: theme.frame, backgroundColor: theme.surface }]}>
          <View style={styles.standardImageFrame}>
            <Image
              accessibilityLabel="PSI Performance Plus app launch artwork"
              resizeMode="contain"
              source={require('../../../assets/images/psi-app-arrived-hero.webp')}
              style={styles.standardImage}
            />
          </View>
        <View style={styles.promiseList}>
          {PSI_PROMISES.map((promise) => (
            <View key={promise.index} style={styles.promise}>
              <Text style={[styles.promiseIndex, { color: theme.accent }]}>{promise.index}</Text>
              <View style={styles.promiseCopy}>
                <Text style={[styles.promiseTitle, { color: theme.text }]}>{promise.title}</Text>
                <Text style={[styles.promiseText, { color: theme.textMuted }]}>{promise.copy}</Text>
              </View>
            </View>
          ))}
        </View>
        </View>

        <View
          style={[
            styles.contactPanel,
            { borderColor: theme.frame, backgroundColor: activeTheme === 'dark' ? colors.panel : theme.surface },
          ]}
        >
          <Text style={[styles.contactKicker, { color: theme.accent }]}>PSI Performance · Pakenham</Text>
          <Text style={[styles.contactTitle, { color: theme.text }]}>Need to speak with the workshop?</Text>
          <View style={styles.workshopFacts}>
            <WorkshopFact icon="time-outline" label="Shop hours" value={'Mon–Fri · 8:30am–5pm\nSaturday · By appointment'} />
            <WorkshopFact icon="location-outline" label="Workshop" value={contact.address} />
          </View>
          <View style={styles.contactActions}>
            <ContactAction
              icon="call"
              iconsLoaded={contactIconFontsLoaded}
              label="Call PSI"
              onPress={() => void Linking.openURL(contact.phoneUrl)}
              theme={theme}
            />
            <ContactAction
              icon="mail"
              iconsLoaded={contactIconFontsLoaded}
              label="Email"
              onPress={() => void Linking.openURL(contact.emailUrl)}
              theme={theme}
            />
            <ContactAction
              icon="map"
              iconsLoaded={contactIconFontsLoaded}
              label="Directions"
              onPress={() => void Linking.openURL(contact.mapsUrl)}
              theme={theme}
            />
            <ContactAction
              icon="instagram"
              iconsLoaded={contactIconFontsLoaded}
              label="Instagram"
              onPress={() => void Linking.openURL(contact.instagram)}
              theme={theme}
            />
            <ContactAction
              icon="facebook"
              iconsLoaded={contactIconFontsLoaded}
              label="Facebook"
              onPress={() => void Linking.openURL(contact.facebook)}
              theme={theme}
            />
            <ContactAction
              icon="website"
              iconsLoaded={contactIconFontsLoaded}
              label="Website"
              onPress={() => void Linking.openURL(contact.website)}
              theme={theme}
            />
          </View>
          <View
            accessibilityLabel="PSI Performance contact QR code"
            style={[
              styles.qrCard,
              compact && styles.qrCardCompact,
              { borderColor: theme.frame, backgroundColor: activeTheme === 'dark' ? colors.silver : theme.surfaceRaised },
            ]}
          >
            <View style={[styles.qrImageFrame, compact && styles.qrImageFrameCompact]}>
              <Image
                accessibilityIgnoresInvertColors
                accessibilityLabel="Scan to save PSI contact"
                resizeMode="contain"
                source={require('../../../assets/images/psi-contact-qr.png')}
                style={styles.qrImage}
              />
            </View>
            <View style={[styles.qrCopy, compact && styles.qrCopyCompact]}>
              <Text style={[styles.qrKicker, compact && styles.qrTextCompact]}>Quick contact</Text>
              <Text style={[styles.qrTitle, compact && styles.qrTitleCompact, { color: activeTheme === 'dark' ? colors.ink : theme.text }]}>Scan to save PSI contact</Text>
              <Text style={[styles.qrDescription, compact && styles.qrDescriptionCompact]}>
                Phone, email, workshop address and website in one scan.
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.footer}>
          <Text style={[styles.footerText, { color: theme.textMuted }]}>© {new Date().getFullYear()} PSI Performance™ · All rights reserved</Text>
          <Pressable
            accessibilityRole="link"
            hitSlop={10}
            onPress={() => void Linking.openURL(contact.privacy)}
            style={({ pressed }) => [styles.footerLinkTarget, pressed && styles.pressed]}
          >
            <Text style={[styles.footerLink, { color: colors.accent }]}>Privacy policy ↗</Text>
          </Pressable>
        </View>

        <BrandRail />
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setShortcutChooserOpen(false)}
        transparent
        visible={shortcutChooserOpen}
      >
        <SafeAreaView edges={['top', 'right', 'bottom', 'left']} style={styles.modalSafeArea}>
          <ScrollView contentContainerStyle={styles.modalBackdrop} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityLabel="Close shortcut chooser"
              accessibilityRole="button"
              onPress={() => setShortcutChooserOpen(false)}
              style={StyleSheet.absoluteFill}
            />
            <View accessibilityViewIsModal style={[styles.modalSheet, { backgroundColor: theme.surface, borderColor: theme.frame }]}>
              <View style={styles.modalHeading}>
                <View style={styles.modalHeadingCopy}>
                  <Text style={[styles.eyebrow, { color: theme.accent }]}>Home shortcuts</Text>
                  <Text style={[styles.modalTitle, { color: theme.text }]}>Choose your tiles</Text>
                </View>
                <Pressable
                  accessibilityLabel="Done choosing shortcuts"
                  accessibilityRole="button"
                  onPress={() => setShortcutChooserOpen(false)}
                  style={({ pressed }) => [styles.closeButton, { backgroundColor: theme.surfaceRaised, borderColor: theme.frame }, pressed && styles.pressed]}
                >
                  <Ionicons color={theme.text} name="close" size={24} />
                </Pressable>
              </View>
              <Text style={[styles.shortcutNotice, { color: theme.textMuted }]}>Choose the tiles shown on Home. Unchecked tiles are hidden. Changes apply immediately on this device.</Text>
              <View accessibilityRole="list" style={styles.shortcutList}>
                {HOME_TILE_IDS.map((id) => {
                  const checked = shortcutIds.includes(id);
                  return (
                    <Pressable
                      accessibilityLabel={HOME_TILE_LABELS[id]}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked }}
                      key={id}
                      onPress={() => toggleShortcut(id)}
                      style={({ pressed }) => [
                        styles.shortcutOption,
                        { borderColor: checked ? theme.accent : theme.frame, backgroundColor: theme.surfaceRaised },
                        pressed && styles.pressed,
                      ]}
                    >
                      <View style={[styles.checkbox, { borderColor: theme.frame, backgroundColor: checked ? theme.accent : 'transparent' }]}>
                        {checked ? <Ionicons color={theme.textInverse} name="checkmark" size={18} /> : null}
                      </View>
                      <Text style={[styles.shortcutOptionText, { color: theme.text }]}>{HOME_TILE_LABELS[id]}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {shortcutSaveError ? <View accessibilityRole="alert"><Text style={[styles.shortcutNotice, { color: theme.textMuted }]}>Your selection could not be saved. Try again before closing.</Text><PrimaryButton label="Retry saving Home tiles" onPress={retrySave} variant="outline" /></View> : null}
              <View style={styles.shortcutModalActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={resetShortcuts}
                  style={({ pressed }) => [styles.shortcutModalButton, { borderColor: theme.frame }, pressed && styles.pressed]}
                >
                  <Text style={[styles.shortcutModalButtonText, { color: theme.text }]}>Reset default</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShortcutChooserOpen(false)}
                  style={({ pressed }) => [styles.shortcutModalButton, { borderColor: theme.accent, backgroundColor: theme.accent }, pressed && styles.pressed]}
                >
                  <Text style={[styles.shortcutModalButtonText, { color: theme.textInverse }]}>Done</Text>
                </Pressable>
              </View>
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>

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
            <View style={styles.modalHeading}>
              <View style={styles.modalHeadingCopy}>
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
            <Text style={styles.modalNotice}>PSI reviews every preferred date before confirming work or requesting a deposit.</Text>
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function TileCell({
  children,
  threeColumns,
}: {
  children: React.ReactNode;
  threeColumns: boolean;
}) {
  return (
    <View style={[styles.tileCell, threeColumns && styles.tileCellThird]}>
      {children}
    </View>
  );
}

function BookingChoice({ detail, label, onPress }: { detail: string; label: string; onPress: () => void }) {
  const { theme } = useThemePreference();
  return (
    <Pressable
      accessibilityHint={detail}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.bookingChoice,
        { borderColor: theme.frame, backgroundColor: theme.surface },
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.bookingChoiceCopy}>
        <Text style={[styles.bookingChoiceTitle, { color: theme.text }]}>{label}</Text>
        <Text style={[styles.bookingChoiceDetail, { color: theme.textMuted }]}>{detail}</Text>
      </View>
      <Ionicons color={theme.accent} name="arrow-forward" size={22} />
    </Pressable>
  );
}

function ContactAction({
  icon,
  iconsLoaded,
  label,
  onPress,
  theme,
}: {
  icon: ContactIconName;
  iconsLoaded: boolean;
  label: string;
  onPress: () => void;
  theme: { frame: string; text: string; accent: string; surface: string };
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.contactAction,
        { borderColor: theme.frame, backgroundColor: theme.surface },
        pressed && styles.pressed,
      ]}
    >
      <ContactActionIcon accentColor={theme.accent} loaded={iconsLoaded} name={icon} />
      <Text style={[styles.contactActionText, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

type ContactIconName = 'call' | 'facebook' | 'instagram' | 'mail' | 'map' | 'website';

const CONTACT_IONICON_NAMES = {
  call: 'call-outline',
  facebook: 'logo-facebook',
  instagram: 'logo-instagram',
  mail: 'mail-outline',
  website: 'globe-outline',
} as const satisfies Record<Exclude<ContactIconName, 'map'>, keyof typeof Ionicons.glyphMap>;

function ContactActionIcon({
  accentColor,
  loaded,
  name,
}: {
  accentColor: string;
  loaded: boolean;
  name: ContactIconName;
}) {
  const hiddenFromAccessibility = {
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants' as const,
  };

  return (
    <View {...hiddenFromAccessibility} style={styles.contactIconCanvas}>
      {!loaded ? null : name === 'map' ? (
        <MaterialCommunityIcons color={accentColor} name="google-maps" size={24} />
      ) : (
        <Ionicons color={accentColor} name={CONTACT_IONICON_NAMES[name]} size={23} />
      )}
    </View>
  );
}

function WorkshopFact({
  icon,
  label,
  value,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string;
}) {
  const { theme } = useThemePreference();

  return (
    <View style={[styles.workshopFact, { borderTopColor: theme.border }]}>
      <Ionicons color={theme.accent} name={icon} size={20} />
      <View style={styles.workshopFactCopy}>
        <Text style={[styles.workshopFactLabel, { color: theme.accent }]}>{label}</Text>
        <Text style={[styles.workshopFactValue, { color: theme.text }]}>{value}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  discoveryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  discoveryLink: { flexGrow: 1, flexBasis: '45%', minWidth: 120, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12 },
  discoveryLabel: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: '800' },
  portalPreviewLink: { alignItems: 'center', flexDirection: 'row', gap: 12, borderWidth: 1, borderRadius: 18, padding: 16, minHeight: 72 },
  screen: { flex: 1, backgroundColor: 'transparent' },
  scroll: { width: '100%', maxWidth: 1120, alignSelf: 'center', gap: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xxl },
  demoBanner: { ...mobileFrame, gap: spacing.xs, backgroundColor: colors.silver, padding: spacing.md },
  compactFrame: { padding: spacing.sm },
  demoTitle: { color: colors.ink, fontSize: 10, fontWeight: '900', letterSpacing: 1.3, textTransform: 'uppercase' },
  demoCopy: { color: '#464646', fontSize: 11, lineHeight: 17 },
  header: { minHeight: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  homeWeather: { alignItems: 'center', justifyContent: 'center', flexDirection: 'row', flexShrink: 1, gap: spacing.xs, minWidth: 0 },
  homeWeatherCompact: { gap: 5 },
  homeWeatherCopy: { alignItems: 'flex-start', minWidth: 0 },
  homeWeatherTemp: { color: colors.silver, fontSize: 12, fontWeight: '900' },
  homeWeatherDate: { color: colors.muted, fontSize: 8, fontWeight: '800' },
  homeWeatherError: { color: colors.muted, fontSize: 9, fontWeight: '900', textAlign: 'center' },
  logo: { width: 96, height: 36 },
  logoCompact: { width: 84, height: 34 },
  accountButton: { width: 46, height: 46, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: colors.white, borderRadius: 23, backgroundColor: colors.white },
  accountPhoto: { width: '100%', height: '100%' },
  heroFrame: { width: '100%', maxWidth: 941, alignSelf: 'center', aspectRatio: 941 / 600, overflow: 'hidden', borderRadius: 20, backgroundColor: '#07121B' },
  heroArtwork: { position: 'absolute', top: 0, left: 0, width: '100%', height: `${1672 / 600 * 100}%` },
  intro: { gap: spacing.xs },
  eyebrow: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1.35, textTransform: 'uppercase' },
  title: { color: colors.white, fontSize: 43, fontWeight: '900', letterSpacing: -1.8, lineHeight: 45, textTransform: 'uppercase' },
  titleCompact: { fontSize: 35, letterSpacing: -1.2, lineHeight: 38 },
  lead: { maxWidth: 620, color: colors.muted, fontSize: 14, lineHeight: 21 },
  sectionHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginTop: spacing.sm },
  sectionTitle: { color: colors.white, fontSize: 15, fontWeight: '900', letterSpacing: .9, textTransform: 'uppercase' },
  sectionHint: { color: colors.accent, fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  shortcutButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1.5, borderRadius: 14, paddingHorizontal: spacing.sm },
  shortcutButtonText: { fontSize: 9, fontWeight: '900', letterSpacing: .7, textTransform: 'uppercase' },
  tileGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.md },
  tileCell: { width: '46%', flexGrow: 0, flexShrink: 1, minWidth: 0, maxWidth: 340 },
  tileCellThird: { width: '30%', minWidth: 180 },
  lowerTileImage: { transform: [{ scale: 1.55 }, { translateY: 7 }] },
  lowerRequestedTileImage: { transform: [{ scale: 1.55 }, { translateY: 10 }] },
  garageTileImage: { transform: [{ scale: 1 }] },
  lowerPlanBuildTileImage: { transform: [{ scale: 1.55 }, { translateY: 3 }] },
  customerCarsTileImage: { transform: [{ scale: 1.42 }, { translateY: 3 }] },
  raiseEventsTileImage: { transform: [{ scale: 1.55 }, { translateY: 3 }] },
  performancePlusTileImage: { transform: [{ scale: 1.08 }, { translateY: 2 }] },
  standardPanel: { ...mobileFrame, overflow: 'hidden', backgroundColor: colors.panel },
  standardImageFrame: { width: '100%', aspectRatio: 1672 / 941, overflow: 'hidden', backgroundColor: colors.inkSoft },
  standardImage: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%' },
  promiseList: { paddingHorizontal: spacing.md },
  promise: { minHeight: 94, flexDirection: 'row', gap: spacing.md, borderTopWidth: 1, borderTopColor: colors.line, paddingVertical: spacing.md },
  promiseIndex: { color: colors.accent, fontSize: 10, fontWeight: '900' },
  promiseCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  promiseTitle: { color: colors.white, fontSize: 15, fontWeight: '900', textTransform: 'uppercase' },
  promiseText: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  contactPanel: { ...mobileFrame, gap: spacing.sm, backgroundColor: colors.panel, padding: spacing.lg },
  contactKicker: { color: colors.accent, fontSize: 10, fontWeight: '900', letterSpacing: 1.1, textTransform: 'uppercase' },
  contactTitle: { color: colors.white, fontSize: 20, fontWeight: '900', textTransform: 'uppercase' },
  workshopFacts: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  workshopFact: { minWidth: 180, flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.sm },
  workshopFactCopy: { flex: 1, minWidth: 0, gap: 2 },
  workshopFactLabel: { color: colors.accent, fontSize: 9, fontWeight: '900', letterSpacing: .8, textTransform: 'uppercase' },
  workshopFactValue: { color: colors.silver, fontSize: 11, lineHeight: 17 },
  contactActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  contactAction: { minHeight: 50, flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, ...mobileFrame, backgroundColor: colors.ink, paddingHorizontal: spacing.md },
  contactIconCanvas: { width: 22, height: 22, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  contactActionText: { color: colors.white, fontSize: 11, fontWeight: '900', textTransform: 'uppercase' },
  qrCard: { ...mobileFrame, flexDirection: 'row', alignItems: 'center', gap: spacing.md, overflow: 'hidden', backgroundColor: colors.silver, padding: spacing.md },
  qrCardCompact: { alignItems: 'center', flexDirection: 'column', gap: spacing.lg, paddingHorizontal: spacing.lg, paddingVertical: spacing.xl },
  qrImageFrame: { width: 118, aspectRatio: 1, flexShrink: 0, overflow: 'hidden', backgroundColor: colors.white },
  qrImageFrameCompact: { width: 132 },
  qrImage: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, width: '100%', height: '100%' },
  qrCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  qrCopyCompact: { alignItems: 'center', flex: 0, width: '100%' },
  qrKicker: { color: '#155D78', fontSize: 9, fontWeight: '900', letterSpacing: 1, textTransform: 'uppercase' },
  qrTextCompact: { textAlign: 'center' },
  qrTitle: { color: colors.ink, fontSize: 15, fontWeight: '900', textTransform: 'uppercase' },
  qrTitleCompact: { fontSize: 16, lineHeight: 20, maxWidth: 270, textAlign: 'center' },
  qrDescription: { color: '#555D61', fontSize: 10, lineHeight: 16 },
  qrDescriptionCompact: { fontSize: 11, lineHeight: 17, maxWidth: 280, textAlign: 'center' },
  footer: { minHeight: 64, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.line },
  footerText: { color: colors.muted, fontSize: 10 },
  footerLinkTarget: { minHeight: 44, justifyContent: 'center' },
  footerLink: { color: colors.accent, fontSize: 10, fontWeight: '900', textDecorationLine: 'underline', textTransform: 'uppercase' },
  modalSafeArea: { flex: 1, backgroundColor: 'rgba(0,0,0,.82)' },
  modalBackdrop: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  modalSheet: { zIndex: 1, width: '100%', maxWidth: 560, gap: spacing.md, ...mobileFrame, backgroundColor: colors.inkSoft, padding: spacing.lg },
  modalHeading: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md },
  modalHeadingCopy: { flex: 1, gap: spacing.xs },
  modalTitle: { color: colors.white, fontSize: 24, fontWeight: '900', lineHeight: 28, textTransform: 'uppercase' },
  closeButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', ...mobileFrame, backgroundColor: colors.ink },
  bookingChoice: { minHeight: 98, flexDirection: 'row', alignItems: 'center', gap: spacing.md, ...mobileFrame, backgroundColor: colors.panel, padding: spacing.md },
  bookingChoiceCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  bookingChoiceTitle: { color: colors.white, fontSize: 16, fontWeight: '900', textTransform: 'uppercase' },
  bookingChoiceDetail: { color: colors.muted, fontSize: 11, lineHeight: 17 },
  modalNotice: { color: colors.muted, fontSize: 10, lineHeight: 16 },
  shortcutNotice: { fontSize: 11, lineHeight: 17 },
  shortcutList: { gap: spacing.xs },
  shortcutOption: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 2, borderRadius: 14, paddingHorizontal: spacing.md },
  checkbox: { width: 28, height: 28, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderRadius: 7 },
  shortcutOptionText: { flex: 1, minWidth: 0, fontSize: 12, fontWeight: '900', textTransform: 'uppercase' },
  shortcutModalActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  shortcutModalButton: { minWidth: 140, minHeight: 48, flexGrow: 1, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderRadius: 14, paddingHorizontal: spacing.md },
  shortcutModalButtonText: { fontSize: 10, fontWeight: '900', letterSpacing: .7, textTransform: 'uppercase' },
  disabled: { opacity: .52 },
  pressed: { opacity: .72 },
});
