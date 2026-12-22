import { Body, Button, Screen, Title } from '@/components/ui';
import { apiDelete } from '@/lib/api';
import { signOut } from '@/lib/auth';
import { theme } from '@/theme';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

const CONFIRM = 'DELETE';

export default function DeleteAccount() {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiDelete('/me');
      await signOut();
      qc.clear();
      router.dismissTo('/');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: theme.gutter }}>
        <Title style={{ fontSize: 22 }}>Delete your account</Title>
        <Body style={{ marginTop: 8 }}>
          This permanently removes your email, profile, tracked bets, follows, notifications and room messages. It can't be
          undone.
        </Body>
        <Body style={{ marginTop: 12 }}>
          Picks you locked stay on record without your name, and we keep payment records.
        </Body>
        <Body style={{ marginTop: 24 }}>Type {CONFIRM} to confirm.</Body>
        <TextInput
          value={text}
          onChangeText={setText}
          autoCapitalize="characters"
          autoCorrect={false}
          accessibilityLabel={`Type ${CONFIRM} to confirm`}
          style={{
            marginTop: 8,
            minHeight: 44,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.borderStrong,
            color: theme.text,
            paddingHorizontal: 12,
            fontFamily: theme.font.mono,
            backgroundColor: theme.surfaceSunken,
          }}
        />
        {error ? <Body style={{ color: theme.loss, marginTop: 12 }}>{error}</Body> : null}
        <View style={{ marginTop: 16, gap: 8 }}>
          <Button
            label={busy ? 'Deleting' : 'Delete my account permanently'}
            disabled={busy || text.trim().toUpperCase() !== CONFIRM}
            onPress={() => void remove()}
          />
          <Button label="Keep my account" variant="outline" disabled={busy} onPress={() => router.back()} />
        </View>
      </ScrollView>
    </Screen>
  );
}
