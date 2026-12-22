import { Badge, badgeFromVerification } from '@/components/Badge';
import { CopyCode } from '@/components/CopyCode';
import { qualityText, type Quality } from '@/components/Quality';
import { LegRow } from '@/components/SlipLegs';
import { Body, Button, Card, Mono } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { startsIn, type SlipLeg } from '@/lib/slipText';
import { theme } from '@/theme';
import { BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

const SHOWN = 3;

const isBookie = (b: unknown): b is Bookie => typeof b === 'string' && b in BOOKIE_LABELS;
const legsOf = (v: unknown): SlipLeg[] =>
  Array.isArray(v) ? v.map((l) => ({ ...(l as SlipLeg), odds: Number((l as SlipLeg).odds ?? 0) })) : [];

/** Shared shape of every slip in the feed: who, what the bet is, how likely, then one action. */
function SlipCard({
  name,
  onName,
  badge,
  dashed,
  kickoff,
  legs,
  odds,
  meta,
  lowData,
  onOpen,
  children,
}: {
  name: string;
  onName?: () => void;
  badge: ReactNode;
  dashed?: boolean;
  kickoff: Date | null;
  legs: SlipLeg[];
  odds: number;
  meta: string;
  lowData?: boolean;
  /** Opens the slip's own page. Without it, tapping shows the rest of the games. */
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const single = legs.length === 1;
  const limit = lowData ? 1 : SHOWN;
  const shown = all ? legs : legs.slice(0, limit);
  const hidden = legs.length - shown.length;
  const action = onOpen ?? (legs.length > limit ? () => setAll((v) => !v) : undefined);

  return (
    <Card dashed={dashed} style={{ marginBottom: theme.space[3] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text
          numberOfLines={1}
          onPress={onName}
          accessibilityRole={onName ? 'link' : undefined}
          style={{ flexShrink: 1, color: theme.text, fontFamily: theme.font.uiMed, fontSize: 14 }}
        >
          {name}
        </Text>
        {badge}
        <View style={{ flex: 1 }} />
        {kickoff ? <Body muted style={{ fontSize: 13 }}>{startsIn(kickoff)}</Body> : null}
      </View>
      <Pressable
        accessibilityRole={action ? 'button' : undefined}
        accessibilityHint={onOpen ? 'Opens the slip' : action ? 'Shows or hides the other games' : undefined}
        disabled={!action}
        onPress={action}
        style={{ marginTop: 14, gap: 12 }}
      >
        {shown.map((l, i) => (
          <LegRow key={i} leg={l} big={single} plain={lowData} />
        ))}
        {single || !odds ? null : (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              ...(shown.length ? { borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 10 } : {}),
            }}
          >
            <Body style={!onOpen && action ? { color: theme.text, textDecorationLine: 'underline' } : undefined}>
              {!legs.length ? 'Total odds' : !onOpen && action ? (hidden > 0 ? `Show all ${legs.length} games` : 'Show less') : hidden > 0 ? `+${hidden} more · ${legs.length} games` : `${legs.length} games`}
            </Body>
            <Mono style={{ fontSize: 26 }}>{odds.toFixed(2)}</Mono>
          </View>
        )}
        {meta ? <Body muted style={{ fontSize: 13 }}>{meta}</Body> : null}
      </Pressable>
      {children ? <View style={{ marginTop: 14 }}>{children}</View> : null}
    </Card>
  );
}

export function PickCard({ pick, lowData }: { pick: Record<string, unknown>; lowData?: boolean }) {
  const id = String(pick._id ?? pick.id ?? '');
  const result = String(pick.result ?? 'pending');
  const kickoff = pick.firstKickoff ? new Date(String(pick.firstKickoff)) : null;
  const started = kickoff ? kickoff.getTime() <= Date.now() : false;
  const profit = Number(pick.profitUnits ?? 0);
  const settled = result !== 'pending';
  const { code, bookie } = pick;
  const open = () => router.push(`/pick/${id}`);

  return (
    <SlipCard
      name={String(pick.tipsterHandle ?? 'Tipster')}
      onName={() => router.push(`/tipster/${String(pick.tipsterId)}`)}
      badge={<Badge kind={badgeFromVerification(String(pick.verification ?? 'pick'))} />}
      kickoff={settled ? null : kickoff}
      legs={legsOf(pick.legs)}
      odds={Number(pick.totalOdds ?? 0)}
      meta={settled ? '' : qualityText(pick.quality as Quality | undefined)}
      lowData={lowData}
      onOpen={open}
    >
      {settled ? (
        <Mono style={{ color: profit > 0 ? theme.accent : profit < 0 ? theme.loss : theme.textMuted, fontSize: 18 }}>
          {result.toUpperCase()} {profit > 0 ? '+' : ''}
          {profit.toFixed(1)}u
        </Mono>
      ) : pick.locked ? (
        <Body>For this tipster's subscribers only.</Body>
      ) : started ? null : typeof code === 'string' && isBookie(bookie) ? (
        <CopyCode id={id} kind="pick" code={code} bookie={bookie} record={() => apiPost(`/picks/${id}/copy`, { bookie })} />
      ) : (
        <Button label="See the pick" variant="outline" onPress={open} />
      )}
    </SlipCard>
  );
}

export function SpottedCard({ item, lowData }: { item: Record<string, unknown>; lowData?: boolean }) {
  const slip = (item.slip ?? {}) as { code?: string; bookie?: string; legs?: unknown };
  const sighting = (item.firstSighting ?? {}) as { channel?: string };
  const others = Number(item.alsoPostedBy ?? 0);
  const kickoff = item.firstKickoff ? new Date(String(item.firstKickoff)) : null;
  const started = kickoff ? kickoff.getTime() <= Date.now() : false;
  const id = String(item._id ?? item.id ?? '');
  const meta = [qualityText(item.quality as Quality | undefined), others ? `${others + 1} channels` : ''].filter(Boolean).join(' · ');

  return (
    <SlipCard
      name={String(sighting.channel ?? 'Channel')}
      badge={<Badge kind="unverified" />}
      dashed
      kickoff={kickoff}
      legs={legsOf(slip.legs)}
      odds={Number(item.totalOdds ?? 0)}
      meta={meta}
      lowData={lowData}
    >
      {slip.code && isBookie(slip.bookie) && !started ? (
        <CopyCode id={id} kind="spotted" code={slip.code} bookie={slip.bookie} record={() => apiPost(`/spotted/${id}/copy`)} />
      ) : null}
    </SlipCard>
  );
}
