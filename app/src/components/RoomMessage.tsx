import { ChallengeCard } from '@/components/ChallengeCard';
import { LegRow } from '@/components/SlipLegs';
import { Body, Mono } from '@/components/ui';
import type { RoomMessage as Message, RoomSlip } from '@/lib/rooms';
import { startsIn } from '@/lib/slipText';
import { kickoffTime } from '@/lib/matchText';
import { theme } from '@/theme';
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

export function ThumbIcon({ on, size = 14 }: { on: boolean; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={on ? theme.accent : 'none'}>
      <Path
        d="M7 11v9H4v-9h3Zm0 0 4-8a2.5 2.5 0 0 1 2.5 2.5V9H19a2 2 0 0 1 2 2.3l-1.1 7A2 2 0 0 1 17.9 20H7"
        stroke={on ? theme.accent : theme.textMuted}
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function SlipInChat({ slip, onLongPress }: { slip: RoomSlip; onLongPress: () => void }) {
  const more = slip.games - 1;
  const state = slip.result === 'pending' ? startsIn(new Date(slip.firstKickoff)) : slip.result.toUpperCase();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens the slip. Hold for more."
      onPress={() => router.push(`/pick/${slip.id}`)}
      onLongPress={onLongPress}
      style={{ gap: 8, padding: 12, borderRadius: theme.radius.card, backgroundColor: theme.bg, borderWidth: 1, borderColor: theme.border }}
    >
      {slip.firstLeg ? <LegRow leg={{ ...slip.firstLeg, odds: Number(slip.firstLeg.odds) }} /> : <Body>For this tipster's subscribers only.</Body>}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Body muted style={{ flex: 1, fontSize: 13 }}>
          {[more > 0 && !slip.locked ? `+${more} more` : '', state].filter(Boolean).join(' · ')}
        </Body>
        {more > 0 || slip.locked ? <Mono style={{ fontSize: 18 }}>{slip.odds.toFixed(2)}</Mono> : null}
      </View>
    </Pressable>
  );
}

/** One chat message. Tapping it opens what you can do with it. */
export function RoomMessage({ m, first, onPress, onAgree, onAccept }: {
  m: Message;
  first: boolean;
  onPress: () => void;
  onAgree: () => void;
  /** Takes on the challenge in this message. */
  onAccept?: () => void;
}) {
  const c = m.challenge;
  // A challenge says it all on its card, so its text is only for previews.
  const text = c ? undefined : m.text;
  // A slip or challenge on its own is already a box, so it gets no bubble around it.
  const bare = Boolean(m.slip ?? c) && !text && !m.replyTo;
  return (
    <View style={{ alignItems: m.mine ? 'flex-end' : 'flex-start', marginTop: first ? 14 : 3 }}>
      {first ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4, paddingHorizontal: 4 }}>
          {m.mine ? null : (
            <Text
              accessibilityRole={m.tipsterId ? 'link' : undefined}
              onPress={m.tipsterId ? () => router.push(`/tipster/${m.tipsterId}`) : undefined}
              style={{ color: m.tipsterId ? theme.info : theme.textSecondary, fontFamily: theme.font.uiSemi, fontSize: 13 }}
            >
              {m.author}
            </Text>
          )}
          {m.tipsterId && !m.mine ? <Body style={{ fontSize: 12, color: theme.info }}>Tipster</Body> : null}
          <Body muted style={{ fontSize: 12 }}>{kickoffTime(m.createdAt)}</Body>
        </View>
      ) : null}
      <Pressable
        // A card has its own button, which a screen reader can only reach if the bubble isn't one too.
        accessible={!m.slip && !c}
        accessibilityRole="button"
        accessibilityHint="Shows what you can do with this message"
        onPress={onPress}
        onLongPress={onPress}
        style={{
          maxWidth: '84%',
          minWidth: m.slip || c ? '84%' : undefined,
          gap: 8,
          paddingHorizontal: bare ? 0 : 12,
          paddingVertical: bare ? 0 : 9,
          borderRadius: theme.radius.panel,
          borderWidth: bare ? 0 : 1,
          borderColor: m.mine ? theme.accentBorder : theme.border,
          backgroundColor: m.mine ? theme.accentSurface : theme.surface,
        }}
      >
        {m.replyTo ? (
          <View style={{ borderLeftWidth: 2, borderLeftColor: theme.borderStrong, paddingLeft: 8 }}>
            {m.replyTo.gone ? (
              <Body muted style={{ fontSize: 13 }}>Message not available</Body>
            ) : (
              <>
                <Text style={{ color: theme.textSecondary, fontFamily: theme.font.uiMed, fontSize: 12 }}>{m.replyTo.author}</Text>
                <Body muted numberOfLines={2} style={{ fontSize: 13 }}>{m.replyTo.text}</Body>
              </>
            )}
          </View>
        ) : null}
        {text ? <Text style={{ color: theme.text, fontFamily: theme.font.ui, fontSize: 15, lineHeight: 21 }}>{text}</Text> : null}
        {m.slip ? <SlipInChat slip={m.slip} onLongPress={onPress} /> : null}
        {c ? (
          <ChallengeCard
            c={c}
            flush
            action={c.status === 'open' && !c.mine && onAccept && Date.parse(c.kickoff) > Date.now() ? { label: 'Take it on', onPress: onAccept } : undefined}
          />
        ) : null}
      </Pressable>
      {m.agreeCount > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${m.agreeCount} agree`}
          accessibilityState={{ selected: m.agreed }}
          disabled={m.mine}
          hitSlop={10}
          onPress={onAgree}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            marginTop: 4,
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: theme.radius.pill,
            backgroundColor: m.agreed ? theme.accentSurface : theme.surface,
          }}
        >
          <ThumbIcon on={m.agreed} />
          <Text style={{ color: m.agreed ? theme.accent : theme.textSecondary, fontFamily: theme.font.uiMed, fontSize: 13 }}>{m.agreeCount}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
