import { Body, Button, Card, Mono, Screen, Title } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

function BookieChips({ value, onChange }: { value: Bookie; onChange: (b: Bookie) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
      {BOOKIES.map((b) => {
        const active = value === b;
        return (
          <Pressable
            key={b}
            onPress={() => onChange(b)}
            style={{
              minHeight: 38,
              paddingHorizontal: 12,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: active ? theme.accentBorder : theme.border,
              backgroundColor: active ? theme.accentSurface : theme.surface,
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: active ? theme.accent : theme.text, fontFamily: theme.font.uiMed, fontSize: 13 }}>
              {BOOKIE_LABELS[b]}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export default function Convert() {
  const [code, setCode] = useState('');
  const [from, setFrom] = useState<Bookie>('sportybet');
  const [to, setTo] = useState<Bookie>('bet9ja');
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await apiPost('/convert', { code: code.trim().toUpperCase(), from, to }));
    } catch (e) {
      setResult(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title style={{ marginTop: 8, fontSize: 22 }}>Convert</Title>
      <TextInput
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        placeholder="Booking code"
        placeholderTextColor={theme.textMuted}
        accessibilityLabel="Booking code"
        style={{
          marginTop: 16,
          minHeight: 44,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          backgroundColor: theme.surfaceSunken,
          color: theme.text,
          paddingHorizontal: 16,
          fontFamily: theme.font.mono,
        }}
      />
      <Body muted style={{ marginTop: 16, marginBottom: 8 }}>From</Body>
      <BookieChips value={from} onChange={setFrom} />
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 14, marginBottom: 8 }}>
        <Body muted style={{ flex: 1 }}>To</Body>
        <Button
          label="Swap"
          variant="ghost"
          onPress={() => {
            setFrom(to);
            setTo(from);
          }}
        />
      </View>
      <BookieChips value={to} onChange={setTo} />
      <View style={{ marginTop: 20 }}>
        <Button
          label={busy ? 'Converting' : 'Convert'}
          disabled={busy || code.trim().length < 4 || from === to}
          onPress={() => void run()}
        />
      </View>
      {from === to ? <Body style={{ color: theme.warn, marginTop: 8 }}>Pick two different bookies.</Body> : null}
      {error ? <Body style={{ color: theme.loss, marginTop: 12 }}>{error}</Body> : null}
      {result ? (
        <Card style={{ marginTop: 16 }}>
          <Mono>
            {String(result.legsAvailable)} of {String(result.legsTotal)} legs available
          </Mono>
          <Body style={{ marginTop: 8 }}>{String(result.note ?? '')}</Body>
        </Card>
      ) : null}
    </Screen>
  );
}
