import { theme } from '@/theme';
import { Text, TextInput, View, type TextInputProps } from 'react-native';

/** A labelled box for digits: money, account and ID numbers. */
export function NumberField({ label, value, max, onChange, ...rest }: { label: string; value: string; max: number; onChange: (digits: string) => void } & Omit<TextInputProps, 'onChange' | 'value'>) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 14 }}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={(t) => onChange(t.replace(/\D/g, '').slice(0, max))}
        keyboardType="number-pad"
        placeholderTextColor={theme.textMuted}
        style={{
          minHeight: 48,
          paddingHorizontal: 14,
          borderRadius: theme.radius.card,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          backgroundColor: theme.surface,
          color: theme.text,
          fontFamily: theme.font.mono,
          fontSize: 18,
        }}
        {...rest}
      />
    </View>
  );
}
