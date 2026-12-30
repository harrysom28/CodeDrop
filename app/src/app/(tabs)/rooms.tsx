import { Teams } from '@/components/SlipLegs';
import { Body, Card, ErrorState, Loading, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet } from '@/lib/api';
import { kickoffText } from '@/lib/matchText';
import { useOpenMatchRoom } from '@/lib/openRoom';
import { ago, type RoomMatch, type RoomRow } from '@/lib/rooms';
import { theme } from '@/theme';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

function Row({ first, title, side, line, match, disabled, onPress }: {
  first: boolean;
  title: string;
  side?: string;
  line: string;
  match?: { homeTeam: string; awayTeam: string } | null;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderTopWidth: first ? 0 : 1, borderTopColor: theme.border }}
    >
      {match ? <Teams home={match.homeTeam} away={match.awayTeam} size={22} /> : null}
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>{title}</Text>
          {side ? <Body muted style={{ fontSize: 13 }}>{side}</Body> : null}
        </View>
        <Body muted numberOfLines={1} style={{ fontSize: 13 }}>{line}</Body>
      </View>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ marginBottom: 24 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16, marginBottom: 8 }}>{title}</Text>
      <Card style={{ padding: 0 }}>{children}</Card>
    </View>
  );
}

export default function RoomsList() {
  const q = useQuery({
    queryKey: ['rooms'],
    queryFn: () => apiGet<{ items: RoomRow[]; suggested: RoomMatch[] }>('/rooms'),
    refetchInterval: 30_000,
  });
  const start = useOpenMatchRoom();
  // Only a pull shows the spinner; the quiet refresh must not push the list down.
  const [pulling, setPulling] = useState(false);
  const pull = async () => {
    setPulling(true);
    await q.refetch();
    setPulling(false);
  };

  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const { items, suggested } = q.data;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView
        contentContainerStyle={{ padding: 16 }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void pull()} tintColor={theme.accent} />}
      >
        <Section title="Open chats">
          {items.map((r, i) => (
            <Row
              key={r.id}
              first={i === 0}
              title={r.title}
              side={r.last ? ago(r.last.at) : undefined}
              line={r.last ? `${r.last.author}: ${r.last.text}` : r.match ? kickoffText(r.match.kickoff) : 'No messages yet'}
              match={r.match}
              onPress={() => {
                track('room_joined', { id: r.id });
                router.push(`/room/${r.id}`);
              }}
            />
          ))}
        </Section>
        {suggested.length ? (
          <Section title="Start a match chat">
            {suggested.map((m, i) => (
              <Row
                key={m.id}
                first={i === 0}
                title={`${m.homeTeam} vs ${m.awayTeam}`}
                line={`${m.league} · ${kickoffText(m.kickoff)}`}
                match={m}
                disabled={start.isPending}
                onPress={() => start.mutate(m.id)}
              />
            ))}
          </Section>
        ) : null}
        {start.isError ? <Body style={{ color: theme.loss }}>{(start.error as Error).message}</Body> : null}
        <Body muted style={{ fontSize: 13 }}>Match chats close four hours after kickoff.</Body>
      </ScrollView>
    </Screen>
  );
}
