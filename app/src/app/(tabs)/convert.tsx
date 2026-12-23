import { Body, Button, Card, Chip, FooterNote, IconButton, Mono, Screen, Tick, Title } from '@/components/ui';
import { track } from '@/lib/analytics';
import { ApiError, apiPost } from '@/lib/api';
import { openBookie } from '@/lib/copy';
import { readPastedCode } from '@/lib/pastedCode';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

interface SlipLeg {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  odds: number;
  kickoff: string;
}
interface Converted {
  code: string;
  from: Bookie;
  to: Bookie;
  oddsSource: number;
  legs: Array<{ source: SlipLeg }>;
}

/**
 * No bookie lets us create a code, so this reads the slip and becomes a checklist to work through
 * while adding the same games on the other bookie.
 */
export default function Convert() {
  const [result, setResult] = useState<Converted | null>(null);
  const [code, setCode] = useState('');
  const mine = useSession((s) => s.user?.favouriteBookies) as Bookie[] | undefined;
  const [from, setFrom] = useState<Bookie>(mine?.[0] ?? 'sportybet');
  const [to, setTo] = useState<Bookie>(mine?.[1] ?? (from === 'bet9ja' ? 'sportybet' : 'bet9ja'));

  // "Use it on another bookie" on a card arrives here with the code filled in.
  const link = useLocalSearchParams<{ code?: string; from?: string }>();
  useEffect(() => {
    const bookie = BOOKIES.find((b) => b === link.from);
    if (!link.code || !bookie) return;
    setResult(null);
    setCode(link.code.replace(/[^a-z0-9]/gi, '').slice(0, 16).toUpperCase());
    setFrom(bookie);
    setTo(mine?.find((b) => b !== bookie) ?? (bookie === 'bet9ja' ? 'sportybet' : 'bet9ja'));
    // Used up, so tapping the same link again fills the form again.
    router.setParams({ code: undefined, from: undefined });
    // Only when a new link arrives, not when the profile refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.code, link.from]);

  if (result) return <Checklist slip={result} onNew={() => { setResult(null); setCode(''); }} />;
  return (
    <SlipForm
      {...{ code, setCode, from, to }}
      mine={mine ?? []}
      setRoute={(f, t) => {
        setFrom(f);
        setTo(t);
      }}
      onRead={setResult}
    />
  );
}

function SlipForm({
  code,
  setCode,
  from,
  to,
  mine,
  setRoute,
  onRead,
}: {
  code: string;
  setCode: (c: string) => void;
  from: Bookie;
  to: Bookie;
  mine: Bookie[];
  setRoute: (from: Bookie, to: Bookie) => void;
  onRead: (r: Converted) => void;
}) {
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bookies = [...BOOKIES].sort((a, b) => Number(mine.includes(b)) - Number(mine.includes(a)));

  function choose(b: Bookie) {
    // Choosing the bookie on the other side swaps them, so the two are never the same.
    if (picking === 'from') setRoute(b, b === to ? from : to);
    else setRoute(b === from ? to : from, b);
    setPicking(null);
    setError(null);
  }

  async function paste() {
    const found = readPastedCode(await Clipboard.getStringAsync().catch(() => ''));
    if (!found) return setError('No booking code found in what you copied.');
    setError(null);
    setCode(found.code);
    if (found.bookie) setRoute(found.bookie, found.bookie === to ? from : to);
  }

  async function read() {
    Keyboard.dismiss();
    setPicking(null);
    setBusy(true);
    setError(null);
    try {
      const out = await apiPost<Converted>('/convert', { code, from, to });
      track('convert_read', { from, to, legs: out.legs.length });
      onRead(out);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 404
          ? `${BOOKIE_LABELS[from]} doesn't have this code. It may have expired, or belong to another bookie.`
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: theme.gutter }}>
        <Title style={{ fontSize: 22 }}>Move a slip</Title>
        <Body style={{ marginTop: 4 }}>
          Got a code for a bookie you don't use? See every game in it, then add them on yours.
        </Body>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 20 }}>
          <Side label="From" bookie={from} open={picking === 'from'} onPress={() => setPicking(picking === 'from' ? null : 'from')} />
          <IconButton label="Swap bookies" onPress={() => setRoute(to, from)}>
            <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
              <Path d="M7 8h11l-3-3M17 16H6l3 3" stroke={theme.accent} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          </IconButton>
          <Side label="To" bookie={to} open={picking === 'to'} onPress={() => setPicking(picking === 'to' ? null : 'to')} />
        </View>
        {picking ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {bookies.map((b) => (
              <Chip key={b} label={BOOKIE_LABELS[b]} on={b === (picking === 'from' ? from : to)} onPress={() => choose(b)} />
            ))}
          </View>
        ) : null}

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            marginTop: 12,
            borderRadius: theme.radius.card,
            borderWidth: 1,
            borderColor: theme.borderStrong,
            backgroundColor: theme.surfaceSunken,
          }}
        >
          <TextInput
            value={code}
            onChangeText={(t) => {
              setCode(t.replace(/[^a-z0-9]/gi, '').toUpperCase());
              setError(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            maxLength={16}
            returnKeyType="go"
            onSubmitEditing={() => {
              if (code.length >= 4 && !busy) void read();
            }}
            placeholder={`${BOOKIE_LABELS[from]} code`}
            placeholderTextColor={theme.textMuted}
            accessibilityLabel="Booking code"
            style={{ flex: 1, minHeight: 60, paddingHorizontal: 16, color: theme.text, fontFamily: theme.font.mono, fontSize: 20 }}
          />
          {code ? (
            <Button label="Clear" variant="ghost" onPress={() => { setCode(''); setError(null); }} />
          ) : (
            <Button label="Paste" variant="ghost" onPress={() => void paste()} />
          )}
        </View>
        {error ? (
          <Body accessibilityRole="alert" style={{ color: theme.loss, marginTop: 8 }}>
            {error}
          </Body>
        ) : null}

        <View style={{ marginTop: 12 }}>
          <Button label={busy ? 'Reading slip' : 'Show the games'} disabled={busy || code.length < 4} onPress={() => void read()} />
        </View>
        <Body muted style={{ marginTop: 16, fontSize: 13 }}>
          Bookies don't let other apps create codes, so you add the games yourself. We keep track of what's left.
        </Body>
      </ScrollView>
    </Screen>
  );
}

function Side({ label, bookie, open, onPress }: { label: string; bookie: Bookie; open: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${BOOKIE_LABELS[bookie]}`}
      accessibilityHint="Choose a different bookie"
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={{
        flex: 1,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: theme.radius.card,
        borderWidth: 1,
        borderColor: open ? theme.accent : theme.border,
        backgroundColor: theme.surface,
      }}
    >
      <Body muted style={{ fontSize: 13 }}>{label}</Body>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 17 }}>{BOOKIE_LABELS[bookie]}</Text>
        <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
          <Path
            d={open ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
            stroke={theme.textMuted}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      </View>
    </Pressable>
  );
}

function Checklist({ slip, onNew }: { slip: Converted; onNew: () => void }) {
  const [done, setDone] = useState<number[]>([]);
  const [copied, setCopied] = useState<number | null>(null);
  // `id` stays with a game when it starts and drops to the end of the list.
  const legs = slip.legs
    .map((l, id) => {
      const at = new Date(l.source.kickoff);
      return { ...l.source, id, at, closed: at.getTime() <= Date.now() };
    })
    .sort((a, b) => Number(a.closed) - Number(b.closed) || a.at.getTime() - b.at.getTime());
  const open = legs.filter((l) => !l.closed).length;
  const added = legs.filter((l) => !l.closed && done.includes(l.id)).length;
  const started = legs.length - open;
  const target = BOOKIE_LABELS[slip.to];
  const all = added === open;
  const copiedTeam = legs.find((l) => l.id === copied)?.homeTeam;

  function toggle(id: number) {
    setCopied(null);
    setDone((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  }
  async function copyTeam(id: number, team: string) {
    await Clipboard.setStringAsync(team);
    setCopied(id);
  }

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: theme.gutter }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Body muted style={{ fontSize: 13 }}>
              {BOOKIE_LABELS[slip.from]} to {target}
            </Body>
            <Mono style={{ fontSize: 22 }}>{slip.code}</Mono>
          </View>
          <Button label="New code" variant="outline" onPress={onNew} />
        </View>
        <Body style={{ marginTop: 8 }}>
          {legs.length} game{legs.length === 1 ? '' : 's'} · {slip.oddsSource.toFixed(2)} odds on {BOOKIE_LABELS[slip.from]}.{' '}
          {target} sets its own odds, so check them before you bet.
        </Body>
        {started ? (
          <Body style={{ marginTop: 8, color: theme.warn }}>
            {open === 0
              ? 'Every game has started, so this slip can no longer be placed.'
              : `${started} game${started === 1 ? ' has' : 's have'} started and can't be added.`}
          </Body>
        ) : null}

        <View style={{ gap: 8, marginTop: 16 }}>
          {legs.map((leg) => {
            const { id, closed } = leg;
            const on = !closed && done.includes(id);
            return (
              <Card
                key={id}
                style={{
                  padding: 0,
                  flexDirection: 'row',
                  alignItems: 'center',
                  opacity: closed ? 0.55 : 1,
                  ...(on ? { borderColor: theme.accentBorder, backgroundColor: theme.accentSurface } : {}),
                }}
              >
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on, disabled: closed }}
                  accessibilityLabel={`${leg.homeTeam} vs ${leg.awayTeam}, ${leg.market}, ${leg.selection}, odds ${leg.odds.toFixed(2)}, ${closed ? 'started' : when(leg.at)}`}
                  disabled={closed}
                  onPress={() => toggle(id)}
                  style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14, paddingVertical: 12 }}
                >
                  {closed ? null : <Tick on={on} />}
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>
                      {leg.homeTeam} vs {leg.awayTeam}
                    </Text>
                    <Body>
                      {leg.market} · <Text style={{ fontFamily: theme.font.uiSemi, color: theme.text }}>{leg.selection}</Text>
                    </Body>
                    <Body muted style={{ fontSize: 13 }}>{closed ? 'Started' : when(leg.at)}</Body>
                  </View>
                  <Mono style={{ fontSize: 16 }}>{leg.odds.toFixed(2)}</Mono>
                </Pressable>
                {closed ? (
                  <View style={{ width: 14 }} />
                ) : (
                  <IconButton
                    label={copied === id ? `${leg.homeTeam} copied` : `Copy ${leg.homeTeam} to search`}
                    onPress={() => void copyTeam(id, leg.homeTeam)}
                  >
                    <CopyIcon done={copied === id} />
                  </IconButton>
                )}
              </Card>
            );
          })}
        </View>
        <FooterNote />
      </ScrollView>

      {open > 0 ? (
        <View style={{ padding: theme.gutter, gap: 12, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surface }}>
          <View accessible accessibilityLiveRegion="polite">
            <Body style={all || copiedTeam ? { color: theme.accent } : undefined}>
              {copiedTeam
                ? `${copiedTeam} copied. Paste it in ${target}'s search.`
                : all
                  ? 'All added. Compare the odds before you bet.'
                  : `${added} of ${open} added on ${target}`}
            </Body>
            <View style={{ height: 6, borderRadius: 3, marginTop: 8, backgroundColor: theme.border, overflow: 'hidden' }}>
              <View style={{ height: 6, borderRadius: 3, width: `${(added / open) * 100}%`, backgroundColor: theme.accent }} />
            </View>
          </View>
          <Button label={`Open ${target}`} onPress={() => void openBookie(slip.to)} />
        </View>
      ) : null}
    </Screen>
  );
}

function CopyIcon({ done }: { done: boolean }) {
  const stroke = { stroke: done ? theme.accent : theme.textMuted, strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
      {done ? (
        <Path d="M4.5 10.5l3.5 3.5 7.5-8.5" {...stroke} />
      ) : (
        <>
          <Rect x="7" y="7" width="9.5" height="9.5" rx="2" {...stroke} />
          <Path d="M13 4.5A1.5 1.5 0 0 0 11.5 3H5a2 2 0 0 0-2 2v6.5A1.5 1.5 0 0 0 4.5 13" {...stroke} />
        </>
      )}
    </Svg>
  );
}

function when(d: Date) {
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day}, ${time}`;
}
