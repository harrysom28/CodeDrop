import { NameForm } from '@/components/NameForm';
import { RoomMessage } from '@/components/RoomMessage';
import { Sheet, SheetAction } from '@/components/Sheet';
import { LegRow, Teams } from '@/components/SlipLegs';
import { Body, Button, ErrorState, IconButton, Loading, Mono, Screen } from '@/components/ui';
import { track } from '@/lib/analytics';
import { ApiError, apiDelete, apiGet, apiPost } from '@/lib/api';
import { amount, kickoffText } from '@/lib/matchText';
import { startsRun, type RoomDetail, type RoomMessage as Message } from '@/lib/rooms';
import type { SlipLeg } from '@/lib/slipText';
import { getSupabaseClient } from '@/lib/supabase';
import { theme } from '@/theme';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Alert, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type Feed = { items: Message[] };

/** The match being talked about, always in view, and a way to its page. */
function MatchBar({ match }: { match: NonNullable<RoomDetail['match']> }) {
  const started = Date.parse(match.kickoff) <= Date.now();
  const status = match.homeGoals !== null ? 'Full time' : started ? 'Started' : kickoffText(match.kickoff);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens the match"
      onPress={() => router.push(`/match/${match.id}`)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.border }}
    >
      <Teams home={match.homeTeam} away={match.awayTeam} size={22} />
      <View style={{ flex: 1 }}>
        <Body style={{ color: theme.text }}>{status}</Body>
        <Body muted style={{ fontSize: 13 }}>
          {match.pick && !started ? `Our pick: ${match.pick.label}, ${Math.round(match.pick.chance * 100)}% chance` : match.league}
        </Body>
      </View>
      {match.homeGoals !== null ? (
        <Mono style={{ fontSize: 20 }}>{match.homeGoals}-{match.awayGoals}</Mono>
      ) : (
        <Text style={{ color: theme.accent, fontFamily: theme.font.uiMed }}>See match</Text>
      )}
    </Pressable>
  );
}

export default function Room() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [chosen, setChosen] = useState<Message | null>(null);
  const [sharing, setSharing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [typing, setTyping] = useState(false);
  const live = getSupabaseClient();

  const room = useQuery({ queryKey: ['room', id], queryFn: () => apiGet<RoomDetail>(`/rooms/${id}`) });
  const q = useQuery({
    queryKey: ['room-messages', id],
    queryFn: () => apiGet<Feed>(`/rooms/${id}/messages`),
    refetchInterval: live ? false : 10_000,
  });
  const slips = useQuery({
    queryKey: ['shareable-slips'],
    queryFn: () => apiGet<{ items: Array<{ id: string; odds: number; legs: SlipLeg[] }> }>('/rooms/shareable-slips'),
    enabled: sharing,
  });
  const newestFirst = useMemo(() => [...(q.data?.items ?? [])].reverse(), [q.data]);

  const edit = (fn: (items: Message[]) => Message[]) =>
    qc.setQueryData<Feed>(['room-messages', id], (old) => (old ? { items: fn(old.items) } : old));

  useEffect(() => {
    const subs = [Keyboard.addListener('keyboardDidShow', () => setTyping(true)), Keyboard.addListener('keyboardDidHide', () => setTyping(false))];
    return () => subs.forEach((s) => s.remove());
  }, []);

  // Live updates. A new message is re-read through the server, which knows who this person has blocked.
  useEffect(() => {
    if (!live || !id) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void qc.invalidateQueries({ queryKey: ['room-messages', id] });
      }, 800);
    };
    const change = (items: (old: Message[]) => Message[]) =>
      qc.setQueryData<Feed>(['room-messages', id], (old) => (old ? { items: items(old.items) } : old));
    const on = (event: 'INSERT' | 'UPDATE', table: string) =>
      ({ event, schema: 'public', table, filter: `room_id=eq.${id}` }) as const;
    const channel = live
      .channel(`room:${id}`)
      .on('postgres_changes', on('INSERT', 'room_messages') as never, reload)
      .on('postgres_changes', on('UPDATE', 'room_messages') as never, (p: { new: Record<string, unknown> }) =>
        change((old) => old.map((m) => (m.id === p.new.id ? { ...m, agreeCount: Number(p.new.agree_count ?? m.agreeCount) } : m))),
      )
      // Hidden messages fail the read policy, so their UPDATE never arrives; removals come separately.
      .on('postgres_changes', on('INSERT', 'room_message_removals') as never, (p: { new: Record<string, unknown> }) =>
        change((old) => old.filter((m) => m.id !== p.new.message_id)),
      )
      // Catch up on anything missed while the connection was down.
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') reload();
      });
    return () => {
      clearTimeout(timer);
      void live.removeChannel(channel);
    };
  }, [id, qc, live]);

  /** Runs one action and says what happened. Returns whether it worked. */
  async function act(work: () => Promise<unknown>, done?: string) {
    setNotice(null);
    try {
      await work();
      if (done) setNotice({ text: done });
      return true;
    } catch (e) {
      setNotice({ text: (e as Error).message, bad: true });
      if (e instanceof ApiError && e.status === 409) void room.refetch();
      return false;
    }
  }

  async function send(pickId?: string) {
    if (sending || (!pickId && !text.trim())) return;
    setSending(true);
    const body = pickId ? { pickId } : { text: text.trim() };
    const ok = await act(() => apiPost(`/rooms/${id}/messages`, { ...body, replyToId: replyTo?.id }));
    setSending(false);
    if (!ok) return;
    if (!pickId) setText('');
    setReplyTo(null);
    void q.refetch();
    void qc.invalidateQueries({ queryKey: ['rooms'] });
  }

  async function agree(m: Message) {
    const on = !m.agreed;
    const show = (agreed: boolean, agreeCount: number) => edit((items) => items.map((x) => (x.id === m.id ? { ...x, agreed, agreeCount } : x)));
    show(on, m.agreeCount + (on ? 1 : -1));
    const ok = await act(async () => {
      const out = await apiPost<{ agreeCount: number }>(`/rooms/messages/${m.id}/agree`, { on });
      show(on, out.agreeCount);
    });
    if (!ok) show(m.agreed, m.agreeCount);
  }

  const accept = (m: Message) => {
    const c = m.challenge!;
    Alert.alert(`Take on ${c.creator}?`, `You put in ${amount(c.opponentStake, c.currency)} to say this won't happen: ${c.label}. Winner takes ${amount(c.creatorStake + c.opponentStake, c.currency)}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Take it on',
        onPress: () =>
          void act(async () => {
            await apiPost(`/challenges/${c.id}/accept`);
            track('challenge_accepted');
          }, "You're on. It settles after the game.").then(() => {
            void q.refetch();
            for (const key of ['points', 'plays', 'challenges', 'match']) void qc.invalidateQueries({ queryKey: [key] });
          }),
      },
    ]);
  };

  const drop = (m: Message) => edit((items) => items.filter((x) => x.id !== m.id));
  const report = async (m: Message) => {
    if (await act(() => apiPost(`/rooms/messages/${m.id}/report`), "Reported. You won't see it again.")) drop(m);
  };
  const block = (m: Message) =>
    Alert.alert(`Block ${m.author}?`, "You won't see their messages in any chat, and they can't notify you. They aren't told.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block',
        style: 'destructive',
        onPress: () =>
          void act(() => apiPost(`/rooms/messages/${m.id}/block`), `${m.author} blocked.`).then((ok) => {
            if (ok) void q.refetch();
          }),
      },
    ]);
  const remove = (m: Message) =>
    Alert.alert('Delete this message?', 'It disappears for everyone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void act(() => apiDelete(`/rooms/messages/${m.id}`)).then((ok) => {
            if (ok) drop(m);
          }),
      },
    ]);
  /** Close the sheet first: an alert can't open over one that is still closing. */
  const choose = (fn: (m: Message) => unknown) => () => {
    const m = chosen!;
    setChosen(null);
    setTimeout(() => void fn(m), 350);
  };

  /** On this chat's match while it can still be bet on, otherwise any match. */
  const newChallenge = (m?: Message) => {
    const match = room.data?.match;
    router.push({
      pathname: '/challenge/new',
      params: {
        roomId: id,
        ...(match && Date.parse(match.kickoff) > Date.now() ? { fixtureId: match.id } : {}),
        ...(m ? { messageId: m.id, to: m.author } : {}),
      },
    });
  };

  if (q.isLoading || room.isLoading) return <Loading />;
  const r = room.data;
  if (!r || !q.data) {
    const retry = () => {
      void room.refetch();
      void q.refetch();
    };
    return <ErrorState message={((room.error ?? q.error) as Error)?.message ?? 'Room not found'} onRetry={retry} />;
  }

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <Stack.Screen options={{ title: r.title }} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={headerHeight}
        style={{ flex: 1 }}
      >
        {r.match ? <MatchBar match={r.match} /> : null}
        {newestFirst.length ? (
          <FlatList
            inverted
            data={newestFirst}
            keyExtractor={(m) => m.id}
            keyboardShouldPersistTaps="handled"
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
            contentContainerStyle={{ padding: 16 }}
            renderItem={({ item, index }) => (
              <RoomMessage
                m={item}
                first={startsRun(item, newestFirst[index + 1])}
                onPress={() => setChosen(item)}
                onAgree={() => void agree(item)}
                onAccept={() => accept(item)}
              />
            )}
          />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
            <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 17 }}>{r.over ? 'Nobody said a word' : 'Start the conversation'}</Text>
            {r.over ? null : (
              <Body muted style={{ marginTop: 6, textAlign: 'center' }}>
                {r.match ? `Who takes it, ${r.match.homeTeam} or ${r.match.awayTeam}?` : 'Say what you think about the games.'}
              </Body>
            )}
          </View>
        )}

        <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingHorizontal: 16, paddingTop: 10, paddingBottom: typing ? 12 : Math.max(12, insets.bottom), gap: 8 }}>
          {notice ? (
            <Body accessibilityLiveRegion="polite" style={{ color: notice.bad ? theme.loss : theme.textSecondary, fontSize: 13 }}>{notice.text}</Body>
          ) : null}
          {r.over ? (
            <Body muted style={{ textAlign: 'center', paddingVertical: 8 }}>This match is over, so its chat is closed.</Body>
          ) : r.needsName ? (
            <>
              <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 15 }}>Choose a name to join in</Text>
              <NameForm label="Join" onDone={() => void room.refetch()} />
            </>
          ) : (
            <>
              {replyTo ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', borderLeftWidth: 2, borderLeftColor: theme.accent, paddingLeft: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 13 }}>Replying to {replyTo.mine ? 'yourself' : replyTo.author}</Text>
                    <Body muted numberOfLines={1} style={{ fontSize: 13 }}>{replyTo.text ?? 'Shared a slip'}</Body>
                  </View>
                  <IconButton label="Cancel reply" onPress={() => setReplyTo(null)}>
                    <Text style={{ color: theme.textMuted, fontSize: 18 }}>✕</Text>
                  </IconButton>
                </View>
              ) : null}
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                <Button label="+" accessibilityLabel="Add a challenge or slip" variant="outline" onPress={() => (r.canShareSlips ? setAdding(true) : newChallenge())} />
                <TextInput
                  ref={input}
                  accessibilityLabel="Message"
                  value={text}
                  onChangeText={setText}
                  placeholder="Message"
                  placeholderTextColor={theme.textMuted}
                  maxLength={500}
                  multiline
                  style={{
                    flex: 1,
                    minHeight: theme.tap,
                    maxHeight: 120,
                    borderRadius: theme.radius.card,
                    borderWidth: 1,
                    borderColor: theme.borderStrong,
                    backgroundColor: theme.surfaceSunken,
                    color: theme.text,
                    fontFamily: theme.font.ui,
                    fontSize: 15,
                    paddingHorizontal: 12,
                    paddingVertical: 11,
                  }}
                />
                <Button label={sending ? 'Sending' : 'Send'} disabled={sending || !text.trim()} onPress={() => void send()} />
              </View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>

      <Sheet open={Boolean(chosen)} onClose={() => setChosen(null)}>
        {chosen ? (
          <>
            <Body muted numberOfLines={2} style={{ marginBottom: 8 }}>
              {chosen.mine ? 'You' : chosen.author}: {chosen.text ?? 'Shared a slip'}
            </Body>
            {chosen.mine ? null : <SheetAction label={chosen.agreed ? 'Take back agree' : 'Agree'} onPress={choose(agree)} />}
            {r.over || r.needsName ? null : (
              <SheetAction
                label="Reply"
                onPress={choose((m) => {
                  setReplyTo(m);
                  input.current?.focus();
                })}
              />
            )}
            {chosen.mine || r.needsName ? null : <SheetAction label={`Challenge ${chosen.author}`} onPress={choose(newChallenge)} />}
            {chosen.text ? <SheetAction label="Copy text" onPress={choose((m) => act(() => Clipboard.setStringAsync(m.text!), 'Copied.'))} /> : null}
            {chosen.mine ? (
              <SheetAction label="Delete" danger onPress={choose(remove)} />
            ) : (
              <>
                <SheetAction label="Report" danger onPress={choose(report)} />
                <SheetAction label={`Block ${chosen.author}`} danger onPress={choose(block)} />
              </>
            )}
          </>
        ) : null}
      </Sheet>

      <Sheet open={adding} onClose={() => setAdding(false)}>
        <SheetAction
          label="Create a challenge"
          onPress={() => {
            setAdding(false);
            setTimeout(newChallenge, 350);
          }}
        />
        <SheetAction
          label="Share one of your slips"
          onPress={() => {
            setAdding(false);
            setTimeout(() => setSharing(true), 350);
          }}
        />
      </Sheet>

      <Sheet open={sharing} onClose={() => setSharing(false)}>
        <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: 17, marginBottom: 8 }}>Share a slip</Text>
        {slips.isLoading ? <Body muted>Loading your slips</Body> : null}
        {slips.isError ? <Body style={{ color: theme.loss }}>{(slips.error as Error).message}</Body> : null}
        {slips.data && !slips.data.items.length ? <Body>You have no slips waiting to start.</Body> : null}
        {slips.data?.items.map((s) => (
          <Pressable
            key={s.id}
            accessibilityRole="button"
            onPress={() => {
              setSharing(false);
              void send(s.id);
            }}
            style={{ paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.border }}
          >
            <LegRow leg={{ ...s.legs[0]!, odds: Number(s.legs[0]!.odds) }} extra={s.legs.length > 1 ? `${s.legs.length} games, total odds ${s.odds.toFixed(2)}` : undefined} />
          </Pressable>
        ))}
      </Sheet>
    </Screen>
  );
}
