import { theme } from '@/theme';
import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** A panel from the bottom of the screen. Tapping outside closes it. */
export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' }} />
      <ScrollView
        bounces={false}
        style={{
          flexGrow: 0,
          maxHeight: '70%',
          backgroundColor: theme.surface,
          borderTopWidth: 1,
          borderTopColor: theme.borderStrong,
        }}
        contentContainerStyle={{ padding: theme.space[4], paddingBottom: insets.bottom + theme.space[4] }}
      >
        {children}
      </ScrollView>
    </Modal>
  );
}

export function SheetAction({ label, danger, onPress }: { label: string; danger?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ minHeight: 50, justifyContent: 'center' }}>
      <Text style={{ color: danger ? theme.loss : theme.text, fontFamily: theme.font.uiMed, fontSize: 16 }}>{label}</Text>
    </Pressable>
  );
}
