import { Body, Button, Card, ErrorState, Loading, Mono, Screen, Title } from '@/components/ui';
import { apiDelete, apiGet, apiPost } from '@/lib/api';
import { track } from '@/lib/analytics';
import { theme } from '@/theme';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, View } from 'react-native';

export default function TipsterProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({
    queryKey: ['tipster', id],
    queryFn: () =>
      apiGet<{
        tipster: { handle?: string; displayName?: string; idVerified?: boolean };
        score: { profitUnits?: number; roi?: number; avgClv?: number; settled?: number; maxDrawdownUnits?: number; picksToRank?: number } | null;
        followers: number;
        isFollowing: boolean;
      }>(`/tipsters/${id}`),
  });

  const follow = useMutation({
    mutationFn: async (following: boolean) => {
      if (following) return apiDelete(`/follows/${id}`);
      track('follow', { id });
      await apiPost(`/follows/${id}`);
    },
    onSettled: () => q.refetch(),
  });

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const t = q.data!.tipster;
  const s = q.data!.score;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Title>{t.displayName ?? t.handle ?? 'Tipster'}</Title>
        <Body muted>
          {q.data!.followers} follower{q.data!.followers === 1 ? '' : 's'} {t.idVerified ? '· ID verified' : ''}
        </Body>
        <View style={{ marginTop: 12 }}>
          <Button
            label={q.data!.isFollowing ? 'Following' : 'Follow'}
            variant={q.data!.isFollowing ? 'outline' : 'primary'}
            disabled={follow.isPending}
            onPress={() => follow.mutate(q.data!.isFollowing)}
          />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
          {[
            ['Profit', s ? `${s.profitUnits}u` : '—'],
            ['ROI', s ? `${((s.roi ?? 0) * 100).toFixed(1)}%` : '—'],
            ...(s?.avgClv != null ? [['Beat close', `${(s.avgClv * 100).toFixed(1)}%`]] : []),
            ['Picks', String(s?.settled ?? 0)],
            ['Worst run', s ? `${s.maxDrawdownUnits}u` : '—'],
            ...(s?.picksToRank === 0 ? [] : [['Picks until ranked', String(s?.picksToRank ?? 100)]]),
          ].map(([k, v]) => (
            <Card key={k} style={{ flexBasis: '47%', flexGrow: 1 }}>
              <Body muted>{k}</Body>
              <Mono style={{ marginTop: 4 }}>{v}</Mono>
            </Card>
          ))}
        </View>
        <Body muted style={{ marginTop: 16 }}>
          Every pick is locked and timestamped before kickoff.
        </Body>
      </ScrollView>
    </Screen>
  );
}
