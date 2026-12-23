import { Body, Button, Screen, Title } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { PlayLimits } from '@/components/PlayLimits';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

export default function Limits() {
  const [limit, setLimit] = useState('50000');
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['limits'],
    queryFn: () =>
      apiGet<{ weeklyLimitNaira: number; pendingLimitNaira: number | null; pendingLimitEffectiveAt: string | null }>(
        '/me/limits',
      ),
  });

  useEffect(() => {
    if (q.data?.weeklyLimitNaira != null) setLimit(String(q.data.weeklyLimitNaira));
  }, [q.data?.weeklyLimitNaira]);

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: theme.gutter, paddingBottom: 40 }}>
      <PlayLimits />
      <Title style={{ fontSize: 18, marginTop: 28 }}>Weekly wallet limit</Title>
      <Body style={{ marginTop: 4 }}>
        For subscriptions only, never bet stakes. Raising a limit takes 24 hours. Lowering is instant.
      </Body>
      {q.data?.pendingLimitNaira != null && q.data.pendingLimitEffectiveAt ? (
        <Body style={{ color: theme.warn, marginTop: 8 }}>
          Pending increase to ₦{q.data.pendingLimitNaira.toLocaleString('en-NG')} effective{' '}
          {new Date(q.data.pendingLimitEffectiveAt).toLocaleString()}.
        </Body>
      ) : null}
      <TextInput
        value={limit}
        onChangeText={setLimit}
        keyboardType="number-pad"
        accessibilityLabel="Weekly spend limit in naira"
        style={{
          marginTop: 16,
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
      <View style={{ marginTop: 12 }}>
        <Button
          label="Save limit"
          variant="outline"
          onPress={async () => {
            setError(null);
            setMsg(null);
            try {
              await apiPost('/me/limits', { weeklyLimitNaira: Number(limit) });
              setMsg('Saved. Increases apply after 24 hours.');
              void q.refetch();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      </View>
      {error ? <Body style={{ color: theme.loss, marginTop: 12 }}>{error}</Body> : null}
      {msg ? <Body style={{ color: theme.accent, marginTop: 12 }}>{msg}</Body> : null}
    </ScrollView>
    </Screen>
  );
}
