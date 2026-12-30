import { NameForm } from '@/components/NameForm';
import { ChallengeCard } from '@/components/ChallengeCard';
import { Outcome, PointsNote } from '@/components/Points';
import { Body, Button, ErrorState, Loading, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { ApiError, apiGet, apiPost } from '@/lib/api';
import { type Challenge } from '@/lib/matches';
import { amount, kickoffText } from '@/lib/matchText';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { useSession } from '@/lib/session';
import { router, useLocalSearchParams } from 'expo-router';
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
  const named = useSession((s) => Boolean(s.user?.handle));
  const post = useMutation({
    mutationFn: async (fixtureId: string) => {
      const room = await apiPost<{ id: string }>(`/matches/${fixtureId}/room`);
      await apiPost(`/rooms/${room.id}/messages`, { challengeId: id }).catch((e: Error) => {
        // Already there is as good as posted.
        if (!(e instanceof ApiError) || e.code !== 'already_posted') throw e;
      });
      return room.id;
    },
    onSuccess: (roomId) => {
      for (const key of ['rooms', 'room-messages']) void qc.invalidateQueries({ queryKey: [key] });
      router.push(`/room/${roomId}`);
    },
  });
  if (q.isLoading) return <Loading />;
  const c = q.data;
  if (!c) return <ErrorState message={(q.error as Error)?.message ?? 'Challenge not found'} onRetry={() => void q.refetch()} />;
  const open = c.status === 'open' && Date.parse(c.kickoff) > Date.now();

  const share = () =>
    void Share.share({
      message: `I say ${c.label} in ${c.homeTeam} vs ${c.awayTeam} (${kickoffText(c.kickoff)}). Think I'm wrong? Take me on in CodeDrop, under Play, Challenges. Winner takes ${amount(c.creatorStake + c.opponentStake, c.currency)}${c.currency === 'points' ? ', for play only' : ''}. 18+\n${Linking.createURL(`challenge/${c.id}`)}`,
    });

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <ChallengeCard c={c} />
        {open ? (
          <View style={{ marginTop: 16, gap: 10 }}>
            {c.mine ? (
              <>
                {c.invited ? null : (
                  <>
                    <Button label={post.isPending ? 'Posting' : 'Post in the match chat'} disabled={post.isPending || !named} onPress={() => post.mutate(c.fixtureId)} />
                    {named ? null : (
                      <>
                        <Body>Choose a name to post in chats.</Body>
                        <NameForm />
                      </>
                    )}
                    <Button label="Send to a friend" variant="outline" onPress={share} />
                  </>
                )}
                <Button label="Withdraw challenge" variant="ghost" disabled={act.isPending} onPress={() => act.mutate('cancel')} />
              </>
            ) : (
              <>
                <Button label={`Take it on for ${amount(c.opponentStake, c.currency)}`} disabled={act.isPending} onPress={() => act.mutate('accept')} />
                {c.forMe ? <Button label="No thanks" variant="ghost" disabled={act.isPending} onPress={() => act.mutate('cancel')} /> : null}
              </>
            )}
          </View>
        ) : null}
        <Outcome done={act.isSuccess && act.variables === 'accept' ? "You're on. It settles after the game." : null} error={act.error ?? post.error} />
        <PointsNote />
      </ScrollView>
    </Screen>
  );
}
