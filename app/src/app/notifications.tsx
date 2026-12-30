import { Body, Card, Empty, ErrorState, Loading, Screen } from '@/components/ui';
import { apiGet, apiPatch } from '@/lib/api';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useState } from 'react';

const linkOf = (d?: { roomId?: string; challengeId?: string } | null) =>
  d?.roomId ? `/room/${d.roomId}` : d?.challengeId ? `/challenge/${d.challengeId}` : null;

export default function Notifications() {
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiGet<{ items: Array<{ _id: string; title: string; body: string; data?: { roomId?: string; challengeId?: string } | null }> }>('/me/notifications'),
  });
  const prefs = useQuery({
    queryKey: ['notif-prefs'],
    queryFn: () => apiGet<Record<string, boolean | number>>('/me/notification-prefs'),
  });
  const [tipsterPick, setTipsterPick] = useState(true);

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}>
          <Text style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiMed }}>Tipster locks a pick</Text>
          <Switch
            value={Boolean(prefs.data?.tipsterPick ?? tipsterPick)}
            onValueChange={(v) => {
              setTipsterPick(v);
              void apiPatch('/me/notification-prefs', { tipsterPick: v });
            }}
            trackColor={{ true: theme.accentBorder }}
            thumbColor={theme.accent}
          />
        </View>
        {!q.data?.items.length ? (
          <Empty title="No notifications" body="Quiet hours default to 1am–7am." />
        ) : (
          q.data.items.map((n) => (
            <Pressable
              key={n._id}
              accessibilityRole={linkOf(n.data) ? 'button' : undefined}
              disabled={!linkOf(n.data)}
              onPress={() => router.push(linkOf(n.data) as never)}
            >
              <Card style={{ marginBottom: 8 }}>
                <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi }}>{n.title}</Text>
                <Body style={{ marginTop: 4 }}>{n.body}</Body>
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
