import { AppState, Platform } from 'react-native';
import { REVIEW_ENVIRONMENT } from '@/lib/review-environment';
import { getSupabaseClient } from '@/lib/supabase';

let inFlight = false;

/** The server atomically reserves one request per verified customer per 90 days. */
export async function requestBookingReview(bookingId: string, stillEligible: () => boolean) {
  if (inFlight || Platform.OS === 'web' || REVIEW_ENVIRONMENT.enabled || !stillEligible()) return;
  inFlight = true;
  try {
    // Import only at the positive moment. Older installed builds without the
    // native module safely skip the prompt before reserving a request.
    const store = await import('expo-store-review');
    if (!await store.isAvailableAsync() || !stillEligible() || AppState.currentState !== 'active') return;
    const { data, error } = await getSupabaseClient().rpc('claim_booking_review_prompt', { p_booking_id: bookingId });
    if (error || data !== true || !stillEligible() || AppState.currentState !== 'active') return;
    await store.requestReview();
  } catch {
    // Reviews are optional. Store quotas, missing modules and network failures
    // must never interrupt the booking screen or redirect to a store page.
  } finally {
    inFlight = false;
  }
}
