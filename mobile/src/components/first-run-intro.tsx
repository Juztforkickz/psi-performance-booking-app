import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from '@expo/vector-icons/Ionicons';
import { usePathname, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/ui';
import { useResponsiveLayout } from '@/hooks/use-responsive-layout';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';

const INTRO_KEY = '@psi-performance/first-run-intro/v1';
const STEPS = [
  { icon: 'car-sport-outline', title: 'Add your vehicle', copy: 'Keep your vehicle details together in My Garage.' },
  { icon: 'calendar-outline', title: 'Request a booking', copy: 'Choose the work and preferred date. PSI confirms availability, pricing and timing.' },
  { icon: 'documents-outline', title: 'See your history, dyno results and invoices', copy: 'View verified PSI records. Performance+ unlocks the premium vault.' },
] as const;

/** Only covers Home, so a first launch from a booking or payment link stays usable. */
export function FirstRunIntro({ eligible }: { eligible: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const { horizontalPadding } = useResponsiveLayout();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(INTRO_KEY).then(value => {
      if (active) setVisible(value !== 'complete');
    }).catch(() => { if (active) setVisible(true); });
    return () => { active = false; };
  }, []);

  const finish = (destination?: '/garage' | '/booking') => {
    setVisible(false);
    void AsyncStorage.setItem(INTRO_KEY, 'complete').catch(() => undefined);
    if (destination) router.push(destination);
  };

  return <Modal animationType="fade" transparent visible={visible && eligible && pathname === '/' && !REVIEW_ENVIRONMENT.enabled} onRequestClose={() => finish()}>
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingHorizontal: horizontalPadding }]}>
        <View accessibilityViewIsModal style={styles.card}>
          <Text style={styles.eyebrow}>Welcome to PSI Garage</Text>
          <Text accessibilityRole="header" style={styles.title}>Everything for your car. Everything PSI.</Text>
          <View style={styles.steps}>
            {STEPS.map((step, index) => <View key={step.title} style={styles.step}>
              <View style={styles.icon}><Ionicons name={step.icon} size={26} color="#65CFF8" /></View>
              <View style={styles.stepCopy}>
                <Text style={styles.stepTitle}>{index + 1}. {step.title}</Text>
                <Text style={styles.copy}>{step.copy}</Text>
              </View>
            </View>)}
          </View>
          <PrimaryButton label="Add my vehicle" onPress={() => finish('/garage')} />
          <PrimaryButton label="Request a booking" variant="outline" onPress={() => finish('/booking')} />
          <PrimaryButton label="Browse PSI" variant="outline" onPress={() => finish()} />
        </View>
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'rgba(5, 9, 13, 0.97)' },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingVertical: 24 },
  card: { width: '100%', maxWidth: 620, alignSelf: 'center', padding: 24, borderRadius: 22, borderWidth: 1, borderColor: '#687B89', backgroundColor: '#111D28', gap: 16 },
  eyebrow: { color: '#65CFF8', fontSize: 13, fontWeight: '800', letterSpacing: 1 },
  title: { color: '#FFFFFF', fontSize: 27, lineHeight: 34, fontWeight: '900' },
  steps: { gap: 20, paddingVertical: 8 },
  step: { flexDirection: 'row', gap: 14, alignItems: 'flex-start' },
  icon: { width: 44, height: 44, borderRadius: 14, backgroundColor: '#1C2C39', alignItems: 'center', justifyContent: 'center' },
  stepCopy: { flex: 1, minWidth: 0, gap: 5 },
  stepTitle: { color: '#FFFFFF', fontSize: 17, lineHeight: 23, fontWeight: '800' },
  copy: { color: '#CAD2D8', fontSize: 14, lineHeight: 21 },
});
