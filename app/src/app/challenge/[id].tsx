import { ChallengeCard } from '@/components/ChallengeCard';
import { Outcome, PointsNote } from '@/components/Points';
import { Button, ErrorState, Loading, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { apiGet, apiPost } from '@/lib/api';
import { type Challenge } from '@/lib/matches';
import { kickoffText, points } from '@/lib/matchText';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, Share, View } from 'react-native';

export default function ChallengeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['challenge', id], queryFn: () => apiGet<Challenge>(`/challenges/${id}`) });
  const act = useMutation({
    mutationFn: (what: 'accept' | 'cancel') => apiPost(`/challenges/${id}/${what}`),
    onSuccess: (_, what) => {
      if (what === 'accept') track('challenge_accepted');
    },
    onSettled: () => {
      for (const key of ['challenge', 'challenges', 'points', 'plays', 'match']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  if (q.isLoading) return <Loading />;
  const c = q.data;
  if (!c) return <ErrorState message={(q.error as Error)?.message ?? 'Challenge not found'} onRetry={() => void q.refetch()} />;
  const open = c.status === 'open' && Date.parse(c.kickoff) > Date.now();

  const share = () =>
    void Share.share({
      message: `I say ${c.label} in ${c.homeTeam} vs ${c.awayTeam} (${kickoffText(c.kickoff)}). Think I'm wrong? Take me on in CodeDrop, under Play, Challenges. Winner takes ${points(c.creatorStake + c.opponentStake)}, for play only. 18+\n${Linking.createURL(`challenge/${c.id}`)}`,
    });

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <ChallengeCard c={c} />
        {open ? (
          <View style={{ marginTop: 16, gap: 10 }}>
            {c.mine ? (
              <>
                <Button label="Send to a friend" onPress={share} />
                <Button label="Withdraw challenge" variant="ghost" disabled={act.isPending} onPress={() => act.mutate('cancel')} />
              </>
            ) : (
              <Button label={`Take it on for ${points(c.opponentStake)}`} disabled={act.isPending} onPress={() => act.mutate('accept')} />
            )}
          </View>
        ) : null}
        <Outcome done={act.isSuccess && act.variables === 'accept' ? "You're on. It settles after the game." : null} error={act.error} />
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}
