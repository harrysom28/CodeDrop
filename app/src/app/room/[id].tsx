import { Body, Button, Card, ErrorState, Loading, Screen } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { getSupabaseClient } from '@/lib/supabase';
import { theme } from '@/theme';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type RoomMsg = {
  _id: string;
  id?: string;
  authorLabel?: string | null;
  text?: string;
  kind: string;
  agreeCount?: number;
  createdAt?: string;
};

export default function MatchRoom() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const q = useQuery({
    queryKey: ['room-messages', id],
    queryFn: () => apiGet<{ items: RoomMsg[] }>(`/rooms/${id}/messages`),
    enabled: Boolean(id),
  });

  // Live updates via Supabase Realtime (postgres_changes on room_messages).
  useEffect(() => {
    const sb = getSupabaseClient();
    if (!sb || !id) return;
    const channel = sb
      .channel(`room:${id}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'room_messages', filter: `room_id=eq.${id}` },
        (payload) => {
          const row = payload.new as Record<string, unknown>;
          if (row.hidden) return;
          const incoming: RoomMsg = {
            _id: String(row.id),
            id: String(row.id),
            authorLabel: (row.author_label as string | null) ?? null,
            text: typeof row.text === 'string' ? row.text : undefined,
            kind: String(row.kind ?? 'text'),
            agreeCount: Number(row.agree_count ?? 0),
            createdAt: typeof row.created_at === 'string' ? row.created_at : undefined,
          };
          qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => {
            const list = old?.items ?? [];
            if (list.some((m) => m._id === incoming._id)) return old ?? { items: [incoming] };
            return { items: [...list, incoming] };
          });
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'room_messages', filter: `room_id=eq.${id}` },
        (payload) => {
          const row = payload.new as Record<string, unknown>;
          const msgId = String(row.id);
          qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => {
            const list = old?.items ?? [];
            return {
              items: list.map((m) =>
                m._id === msgId ? { ...m, agreeCount: Number(row.agree_count ?? m.agreeCount ?? 0) } : m,
              ),
            };
          });
        },
      )
      // Hidden messages fail the read policy, so their UPDATE never arrives; removals come separately.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'room_message_removals', filter: `room_id=eq.${id}` },
        (payload) => {
          const msgId = String((payload.new as Record<string, unknown>).message_id);
          qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => ({
            items: (old?.items ?? []).filter((m) => m._id !== msgId),
          }));
        },
      )
      .subscribe();

    return () => {
      void sb.removeChannel(channel);
    };
  }, [id, qc]);

  async function send() {
    if (!text.trim() || sending) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiPost<RoomMsg>(`/rooms/${id}/messages`, { text: text.trim() });
      setText('');
      qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => {
        const list = old?.items ?? [];
        if (list.some((m) => m._id === created._id)) return old ?? { items: [created] };
        return { items: [...list, created] };
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function agree(msgId: string) {
    setError(null);
    try {
      const out = await apiPost<{ agreeCount: number }>(`/rooms/messages/${msgId}/agree`);
      qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => ({
        items: (old?.items ?? []).map((m) => (m._id === msgId ? { ...m, agreeCount: out.agreeCount } : m)),
      }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function report(msgId: string) {
    setError(null);
    try {
      const out = await apiPost<{ hidden: boolean }>(`/rooms/messages/${msgId}/report`);
      setNotice(out.hidden ? 'Message hidden after reports.' : 'Reported for review.');
      if (out.hidden) {
        qc.setQueryData<{ items: RoomMsg[] }>(['room-messages', id], (old) => ({
          items: (old?.items ?? []).filter((m) => m._id !== msgId),
        }));
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={insets.top + 44}
        style={{ flex: 1 }}
      >
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <Body muted>Live room · slow mode on. Hold a message to report.</Body>
          {notice ? <Body style={{ color: theme.accent, marginTop: 6 }}>{notice}</Body> : null}
          {error ? <Body style={{ color: theme.loss, marginTop: 6 }}>{error}</Body> : null}
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16 }}>
          {!q.data?.items.length ? (
            <Body muted style={{ textAlign: 'center', marginTop: 32 }}>
              No messages yet. Say hello.
            </Body>
          ) : (
            q.data.items.map((m) => (
              <Pressable key={m._id} onLongPress={() => void report(m._id)}>
                <Card style={{ marginBottom: 8 }}>
                  {m.authorLabel ? (
                    <Body muted style={{ fontSize: 12, marginBottom: 4 }}>
                      {m.authorLabel}
                    </Body>
                  ) : null}
                  <Text style={{ color: theme.text, fontFamily: theme.font.ui }}>{m.text ?? m.kind}</Text>
                  <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
                    <Button label={`Agree ${m.agreeCount ?? 0}`} variant="ghost" onPress={() => void agree(m._id)} />
                  </View>
                </Card>
              </Pressable>
            ))
          )}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 8, padding: 16, borderTopWidth: 1, borderTopColor: theme.border }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Message"
            placeholderTextColor={theme.textMuted}
            maxLength={500}
            style={{
              flex: 1,
              minHeight: 44,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.borderStrong,
              color: theme.text,
              paddingHorizontal: 12,
              backgroundColor: theme.surfaceSunken,
            }}
          />
          <Button label={sending ? '…' : 'Send'} disabled={sending || !text.trim()} onPress={() => void send()} />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
