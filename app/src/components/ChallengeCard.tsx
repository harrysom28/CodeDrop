import { Body, Button, Card, Mono } from '@/components/ui';
import { Teams } from '@/components/SlipLegs';
import { type Challenge } from '@/lib/matches';
import { kickoffText, points } from '@/lib/matchText';
import { theme } from '@/theme';
import { Text, View } from 'react-native';

const STATUS: Record<Challenge['status'], string> = {
  open: 'Waiting for someone',
  accepted: 'On',
  won: 'Settled',
  lost: 'Settled',
  void: 'Called off, points returned',
  cancelled: 'Not taken, points returned',
};

/** One challenge, told from the viewer's side. */
export function ChallengeCard({ c, action }: { c: Challenge; action?: { label: string; onPress: () => void; disabled?: boolean; outline?: boolean } }) {
  const involved = c.mine || c.status !== 'open';
  const stake = c.mine ? c.creatorStake : c.opponentStake;
  return (
    <Card style={{ marginTop: 10 }}>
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
        {c.result ? (
          <Text style={{ color: c.result === 'won' ? theme.accent : theme.loss, fontFamily: theme.font.uiSemi }}>
            {c.result === 'won' ? 'Won' : 'Lost'}
          </Text>
        ) : null}
      </View>
      <Body style={{ marginTop: 10 }}>
        {c.mine ? 'You put in' : involved ? "You said it won't happen, with" : "Say it won't happen, with"} <Mono>{points(stake)}</Mono>. Winner takes{' '}
        <Mono>{points(c.creatorStake + c.opponentStake)}</Mono>.
      </Body>
      {involved && !c.result ? <Body muted style={{ fontSize: 13 }}>{c.status === 'accepted' ? `On, against ${c.mine ? c.opponent : c.creator}` : STATUS[c.status]}</Body> : null}
      {action ? (
        <View style={{ marginTop: 12 }}>
          <Button label={action.label} variant={action.outline ? 'outline' : 'primary'} disabled={action.disabled} onPress={action.onPress} />
        </View>
      ) : null}
    </Card>
  );
}
