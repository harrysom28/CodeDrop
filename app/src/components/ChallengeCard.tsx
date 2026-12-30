import { Body, Button, Card, Mono } from '@/components/ui';
import { Teams } from '@/components/SlipLegs';
import { type Challenge } from '@/lib/matches';
import { amount, kickoffText } from '@/lib/matchText';
import { theme } from '@/theme';
import { Text, View } from 'react-native';

const STATUS: Record<Challenge['status'], string> = {
  open: 'Waiting for someone',
  accepted: 'On',
  won: 'Settled',
  lost: 'Settled',
  void: 'No result, stakes returned',
  cancelled: 'Not taken, stake returned',
};

/** One challenge, told from the viewer's side. */
export function ChallengeCard({ c, action, flush }: { c: Challenge; /** No gap above, for use inside a chat message. */ flush?: boolean; action?: { label: string; onPress: () => void; disabled?: boolean; outline?: boolean } }) {
  const playing = c.mine || c.taken;
  const stake = c.mine ? c.creatorStake : c.opponentStake;
  const state = playing
    ? c.status === 'accepted'
      ? `On, against ${c.mine ? c.opponent : c.creator}`
      : c.status === 'open' && c.invited
        ? `Waiting for ${c.invited}`
        : STATUS[c.status]
    : c.status === 'won' || c.status === 'lost'
      ? `${c.status === 'won' ? c.creator : c.opponent} won`
      : c.status === 'open'
        ? null
        : STATUS[c.status];
  return (
    <Card style={{ marginTop: flush ? 0 : 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Teams home={c.homeTeam} away={c.awayTeam} size={22} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 16 }}>
            {c.mine ? `You say: ${c.label}` : `${c.creator} says: ${c.label}`}
          </Text>
          <Body muted style={{ fontSize: 13 }}>
            {c.homeTeam} vs {c.awayTeam} · {kickoffText(c.kickoff)}
          </Body>
        </View>
        {c.forMe && c.status === 'open' ? <Text style={{ color: theme.accent, fontFamily: theme.font.uiSemi }}>For you</Text> : null}
        {c.result ? (
          <Text style={{ color: c.result === 'won' ? theme.accent : theme.loss, fontFamily: theme.font.uiSemi }}>
            {c.result === 'won' ? 'Won' : 'Lost'}
          </Text>
        ) : null}
      </View>
      <Body style={{ marginTop: 10 }}>
        {playing || c.status === 'open' ? (
          <>
            {c.mine ? 'You put in' : c.taken ? "You said it won't happen, with" : "Say it won't happen, with"} <Mono>{amount(stake, c.currency)}</Mono>.{' '}
          </>
        ) : c.opponent ? (
          `${c.opponent} says it won't happen. `
        ) : null}
        Winner takes <Mono>{amount(c.creatorStake + c.opponentStake, c.currency)}</Mono>.
      </Body>
      {state && !c.result ? <Body muted style={{ fontSize: 13 }}>{state}</Body> : null}
      {action ? (
        <View style={{ marginTop: 12 }}>
          <Button label={action.label} variant={action.outline ? 'outline' : 'primary'} disabled={action.disabled} onPress={action.onPress} />
        </View>
      ) : null}
    </Card>
  );
}
