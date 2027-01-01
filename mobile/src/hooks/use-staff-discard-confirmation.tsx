import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { StaffModal } from '@/components/staff-modal';
import { colors, spacing } from '@/constants/brand';

type DiscardConfirmationOptions = {
  title?: string;
  body?: string;
};

export function useStaffDiscardConfirmation({
  title = 'Discard unfinished changes?',
  body = 'Changes on this page have not been saved.',
}: DiscardConfirmationOptions = {}): {
  confirmDiscard: (action: () => void) => void;
  discardDialog: ReactNode;
} {
  const pending = useRef<{ action: () => void; decision: 'pending' | 'keep' | 'discard' } | null>(null);
  const [visible, setVisible] = useState(false);

  const confirmDiscard = useCallback((action: () => void) => {
    if (pending.current) return; // Includes the native dismissal transition.
    pending.current = { action, decision: 'pending' };
    Keyboard.dismiss();
    setVisible(true);
  }, []);

  const finishDismissal = useCallback(() => {
    const request = pending.current;
    if (!request || request.decision === 'pending') return;
    pending.current = null;
    if (request.decision === 'discard') request.action();
  }, []);

  const closeDialog = useCallback((decision: 'keep' | 'discard') => {
    const request = pending.current;
    if (!request || request.decision !== 'pending') return;
    request.decision = decision;
    setVisible(false);
  }, []);

  const keepEditing = useCallback(() => closeDialog('keep'), [closeDialog]);
  const discardChanges = useCallback(() => closeDialog('discard'), [closeDialog]);

  // React Native keeps an iOS modal in the native hierarchy until the fade
  // dismissal completes. Navigating or unmounting its parent before that event
  // can leave the dark native presentation window covering the destination.
  // Android/web do not emit onDismiss; their modal leaves on the hidden commit.
  useEffect(() => {
    if (Platform.OS !== 'ios' && !visible) finishDismissal();
  }, [visible, finishDismissal]);

  const discardDialog = (
    <StaffModal animationType="fade" onDismiss={finishDismissal} onRequestClose={keepEditing} transparent visible={visible}>
      <View style={styles.backdrop}>
        <View accessibilityLabel={title} accessibilityViewIsModal role="alertdialog" style={styles.card}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" style={styles.scroll}>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
            <Pressable accessibilityRole="button" onPress={keepEditing} style={({ pressed }) => [styles.button, styles.keepButton, pressed && styles.pressed]}>
              <Text style={styles.keepText}>Keep editing</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={discardChanges} style={({ pressed }) => [styles.button, styles.discardButton, pressed && styles.pressed]}>
              <Text style={styles.discardText}>Discard changes</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </StaffModal>
  );

  return { confirmDiscard, discardDialog };
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,.82)', padding: spacing.md },
  card: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, width: '100%', maxWidth: 480, maxHeight: '90%', backgroundColor: colors.panel },
  scroll: { flexGrow: 0 },
  content: { gap: spacing.md, padding: spacing.lg },
  title: { color: colors.white, fontSize: 20, fontWeight: '900' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  button: { borderWidth: 1, borderColor: colors.line, borderRadius: 8, width: '100%', minHeight: 48, alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  keepButton: { backgroundColor: colors.silver },
  keepText: { color: colors.ink, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  discardButton: { borderColor: colors.danger, backgroundColor: colors.inkSoft },
  discardText: { color: colors.danger, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  pressed: { opacity: .72 },
});
