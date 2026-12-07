import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton } from '@/components/ui';
import { colors, spacing } from '@/constants/brand';
import { bankDepositSyncMessage, type BankDepositSyncStatus } from '@/lib/bank-deposit-sync';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';
import { getSupabaseClient } from '@/lib/supabase';

export function StaffBankDepositStatus({ bookingId, bookingState }: { bookingId: string; bookingState: string }) {
  const [result, setResult] = useState<{ bookingId: string; value: BankDepositSyncStatus | null; failed: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (REVIEW_ENVIRONMENT.enabled) return;
    let active = true;
    void Promise.resolve(getSupabaseClient().rpc('staff_bank_deposit_sync_status', { p_booking_id: bookingId })).then(({ data, error }) => {
      if (active) setResult({ bookingId, value: error ? null : data as BankDepositSyncStatus | null, failed: !!error });
    }).catch(() => { if (active) setResult({ bookingId, value: null, failed: true }); });
    return () => { active = false; };
  }, [bookingId, bookingState, revision]);
  if (REVIEW_ENVIRONMENT.enabled || !result || result.bookingId !== bookingId || (!result.failed && !result.value)) return null;
  return <View style={styles.card}>
    <Text style={styles.title}>Bank deposit, Xero status</Text>
    <Text accessibilityRole="alert" style={styles.copy}>{result.failed ? 'Xero deposit status could not be loaded. Refresh to check it before making an accounting entry.' : bankDepositSyncMessage(result.value!)}</Text>
    {result.value?.prepayment_id ? <Text selectable style={styles.copy}>Xero prepayment: {result.value.prepayment_id}</Text> : null}
    {result.value?.prepayment_id && result.value.bank_reconciled !== true ? <Text style={styles.copy}>Match this prepayment to the original bank receipt in Xero. Do not create another receipt.</Text> : null}
    {result.value?.error ? <Text selectable style={styles.copy}>Review reference: {result.value.error}</Text> : null}
    <PrimaryButton label="Refresh deposit status" variant="outline" onPress={() => setRevision(value => value + 1)} />
  </View>;
}
const styles = StyleSheet.create({
  card: { gap: spacing.sm, padding: spacing.md, borderWidth: 1, borderColor: colors.accent, borderRadius: 16 },
  title: { color: colors.white, fontSize: 17, fontWeight: '800' },
  copy: { color: colors.silver, fontSize: 14, lineHeight: 21 },
});
