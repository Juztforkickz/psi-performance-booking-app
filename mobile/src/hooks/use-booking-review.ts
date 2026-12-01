import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppState } from 'react-native';
import { requestBookingReview } from '@/lib/app-review';

export function useBookingReview(bookingId: string | null, eligible: boolean) {
  useFocusEffect(useCallback(() => {
    if (!bookingId || !eligible) return;
    let active = true;
    const timer = setTimeout(() => {
      void requestBookingReview(bookingId, () => active && AppState.currentState === 'active');
    }, 3000);
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') { active = false; clearTimeout(timer); }
    });
    return () => { active = false; clearTimeout(timer); subscription.remove(); };
  }, [bookingId, eligible]));
}
