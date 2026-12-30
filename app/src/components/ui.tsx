import { theme } from '@/theme';
import { Link } from 'expo-router';
import type { ReactNode } from 'react';
import Svg, { Path } from 'react-native-svg';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  type TextProps,
  View,
  type ViewStyle,
} from 'react-native';

export function Title({ children, style, ...rest }: TextProps) {
  return (
    <Text {...rest} style={[{ fontFamily: theme.font.title, fontSize: 24, color: theme.text }, style]}>
      {children}
    </Text>
  );
}

export function Body({ children, muted, style, ...rest }: TextProps & { muted?: boolean }) {
  return (
    <Text
      {...rest}
      style={[
        { fontFamily: theme.font.ui, fontSize: 14, color: muted ? theme.textMuted : theme.textSecondary, lineHeight: 20 },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Mono({ children, style, ...rest }: TextProps) {
  return (
    <Text {...rest} style={[{ fontFamily: theme.font.mono, fontSize: 14, color: theme.text }, style]}>
      {children}
    </Text>
  );
}

export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[{ flex: 1, backgroundColor: theme.bg, paddingHorizontal: theme.gutter }, style]}>{children}</View>;
}

export function Card({ children, dashed, style }: { children: ReactNode; dashed?: boolean; style?: ViewStyle }) {
  return (
    <View
      style={[
        {
          backgroundColor: theme.surface,
          borderColor: dashed ? theme.unverifiedBorder : theme.border,
          borderWidth: 1,
          borderStyle: dashed ? 'dashed' : 'solid',
          borderRadius: theme.radius.card,
          padding: theme.space[4],
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'outline' | 'ghost';
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const bg = variant === 'primary' ? theme.accent : 'transparent';
  const color = variant === 'primary' ? theme.accentOn : theme.text;
  const border = variant === 'outline' ? theme.borderStrong : 'transparent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: theme.tap,
        borderRadius: theme.radius.card,
        backgroundColor: disabled ? theme.border : bg,
        borderWidth: variant === 'outline' ? 1 : 0,
        borderColor: border,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: theme.space[4],
      }}
    >
      <Text style={{ fontFamily: theme.font.uiSemi, fontSize: 15, color: disabled ? theme.textMuted : color }}>{label}</Text>
    </Pressable>
  );
}

/** One choice out of several. Lime is kept for the main action, so a chosen chip is only tinted. */
export function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={{
        minHeight: theme.tap,
        paddingHorizontal: 14,
        borderRadius: theme.radius.pill,
        borderWidth: 1,
        borderColor: on ? theme.accentBorder : theme.border,
        backgroundColor: on ? theme.accentSurface : theme.surface,
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: on ? theme.accent : theme.text, fontFamily: theme.font.uiMed }}>{label}</Text>
    </Pressable>
  );
}

/** Underlined tabs for switching the list below. */
export function TextTabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (id: T) => void }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: theme.border }}
      contentContainerStyle={{ gap: 20, paddingHorizontal: theme.gutter }}
    >
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <Pressable
            key={t.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(t.id)}
            style={{ minHeight: theme.tap, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: on ? theme.text : 'transparent' }}
          >
            <Text style={{ color: on ? theme.text : theme.textMuted, fontFamily: on ? theme.font.uiSemi : theme.font.uiMed, fontSize: 15 }}>
              {t.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A row that opens another screen. Stack several inside one Card with no padding. */
export function ListRow({ label, detail, first, onPress }: { label: string; detail?: string; first?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: theme.space[4],
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.border,
      }}
    >
      <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiMed, fontSize: 15 }}>{label}</Text>
      {detail ? <Body muted>{detail}</Body> : null}
      <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
        <Path d="M6 4l4 4-4 4" stroke={theme.textMuted} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    </Pressable>
  );
}

/** The box of a checkbox row. The row itself carries the checkbox role. */
export function Tick({ on }: { on: boolean }) {
  return (
    <View
      style={{
        width: 24,
        height: 24,
        borderRadius: 7,
        borderWidth: on ? 0 : 1.5,
        borderColor: theme.textMuted,
        backgroundColor: on ? theme.accent : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on ? (
        <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
          <Path d="M3.5 8.5l3 3 6-7" stroke={theme.accentOn} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      ) : null}
    </View>
  );
}

export function IconButton({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ minWidth: theme.tap, minHeight: theme.tap, alignItems: 'center', justifyContent: 'center' }}
    >
      {children}
    </Pressable>
  );
}

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={theme.accent} />
    </View>
  );
}

export function Empty({ title, body }: { title: string; body?: string }) {
  return (
    <View style={styles.center}>
      <Title style={{ fontSize: 18 }}>{title}</Title>
      {body ? <Body style={{ marginTop: 8, textAlign: 'center' }}>{body}</Body> : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.center}>
      <Body>{message}</Body>
      {onRetry ? <View style={{ marginTop: 12 }}><Button label="Retry" onPress={onRetry} /></View> : null}
    </View>
  );
}

export function FooterNote() {
  return (
    <Body muted style={{ textAlign: 'center', fontSize: 12, marginVertical: theme.space[4] }}>
      18+ only. Bet with money you can afford to lose.
    </Body>
  );
}

export function TextLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href as never} style={{ fontFamily: theme.font.uiMed, color: theme.accent, fontSize: 14 }}>
      {children}
    </Link>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, backgroundColor: theme.bg, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
