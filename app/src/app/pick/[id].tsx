import { Badge, badgeFromVerification } from '@/components/Badge';
import { Body, Button, Card, ErrorState, Loading, Mono, Screen, Title } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { track } from '@/lib/analytics';
import { copyCode, openBookie } from '@/lib/copy';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import { BOOKIES, BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Share, Text, View } from 'react-native';

export default function SlipDetail() {
  const { id, copy } = useLocalSearchParams<{ id: string; copy?: string }>();
  const qc = useQueryClient();
  const user = useSession((s) => s.user);
  const unit = user?.unitNaira ?? 1000;
  const [sheet, setSheet] = useState(copy === '1');
  const [copyBookie, setCopyBookie] = useState<Bookie>((user?.mainBookie as Bookie | undefined) ?? 'sportybet');
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);

  const q = useQuery({
    queryKey: ['pick', id],
    queryFn: () => apiGet<Record<string, unknown>>(`/picks/${id}`),
  });

  useEffect(() => {
    if (q.data?.bookie && BOOKIES.includes(q.data.bookie as Bookie)) {
      setCopyBookie(q.data.bookie as Bookie);
    }
  }, [q.data?.bookie]);

  useEffect(() => {
    if (copy === '1') {
      setSheet(true);
      track('copy_opened', { id });
    }
  }, [copy, id]);

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />;
  const p = q.data ?? {};
  const legs = (p.legs as Array<Record<string, unknown>>) ?? [];
  const kickoff = p.firstKickoff ? new Date(String(p.firstKickoff)) : null;
  const closed = kickoff ? kickoff.getTime() <= Date.now() : false;
  const locked = Boolean(p.locked);
  const code = typeof p.code === 'string' ? p.code : null;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Badge kind={badgeFromVerification(String(p.verification ?? 'pick'))} />
        <Title style={{ marginTop: 12, fontSize: 22 }}>{String(p.result ?? 'pending').toUpperCase()}</Title>
        <Mono style={{ marginTop: 8 }}>{Number(p.totalOdds ?? 0).toFixed(2)} odds</Mono>
        {locked ? (
          <Card style={{ marginTop: 12, backgroundColor: theme.accentSurface, borderColor: theme.accentBorder }}>
            <Body>VIP pick — subscribe to reveal legs and booking code before kickoff.</Body>
          </Card>
        ) : (
          <>
            {code ? (
              <Card style={{ marginTop: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View>
                  <Body muted style={{ fontSize: 12 }}>
                    {p.bookie ? BOOKIE_LABELS[p.bookie as Bookie] ?? String(p.bookie) : 'Booking code'}
                  </Body>
                  <Mono style={{ fontSize: 20 }}>{code}</Mono>
                </View>
                <Button
                  label="Share"
                  variant="outline"
                  onPress={() => void Share.share({ message: p.bookie ? `${String(p.bookie).toUpperCase()} code: ${code}` : code })}
                />
              </Card>
            ) : null}
            {legs.map((l, i) => (
              <Card key={i} style={{ marginTop: 8 }}>
                <Text style={{ color: theme.text, fontFamily: theme.font.uiMed }}>
                  {String(l.homeTeam)} vs {String(l.awayTeam)}
                </Text>
                <Body>
                  {String(l.market)} · {String(l.selection)}
                </Body>
                <Mono>{Number(l.odds ?? 0).toFixed(2)}</Mono>
              </Card>
            ))}
          </>
        )}
        <Body muted style={{ marginTop: 12 }}>
          Locked {p.lockedAt ? new Date(String(p.lockedAt)).toLocaleString() : ''} ·{' '}
          <Text onPress={() => router.push(`/proof/${id}`)} style={{ color: theme.accent }}>
            proof
          </Text>
        </Body>
        <View style={{ marginTop: 16 }}>
          <Button
            label={closed ? 'Copy closed · games started' : locked ? 'VIP locked' : 'Copy'}
            disabled={closed || locked}
            onPress={() => {
              setCopyError(null);
              setSheet(true);
              track('copy_opened', { id });
            }}
          />
        </View>
      </ScrollView>
      <Modal visible={sheet && !closed && !locked} transparent animationType="slide">
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}>
          <View style={{ backgroundColor: theme.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16 }}>
            <Title style={{ fontSize: 18 }}>Copy this slip</Title>
            <View style={{ backgroundColor: theme.warnSurface, borderRadius: 12, padding: 12, marginTop: 12 }}>
              <Body style={{ color: theme.warn }}>Odds can move. You're copying the current bookie price, not a guarantee.</Body>
            </View>
            {/* A code only works on the bookie it came from, so there's no choice to make. */}
            {code ? null : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 12 }}>
              {BOOKIES.map((b) => {
                const active = copyBookie === b;
                return (
                  <Pressable
                    key={b}
                    onPress={() => setCopyBookie(b)}
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 12,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: active ? theme.accentBorder : theme.border,
                      backgroundColor: active ? theme.accentSurface : theme.surfaceSunken,
                      justifyContent: 'center',
                    }}
                  >
                    <Text style={{ color: active ? theme.accent : theme.text, fontFamily: theme.font.uiMed, fontSize: 13 }}>
                      {BOOKIE_LABELS[b]}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>}
            {code ? (
              <View style={{ marginTop: 12 }}>
                <Body muted>{BOOKIE_LABELS[copyBookie]} code</Body>
                <Mono style={{ fontSize: 20 }}>{code}</Mono>
              </View>
            ) : (
              <Body style={{ marginTop: 12 }}>This pick has no booking code. Track it, then add the games yourself.</Body>
            )}
            <Mono style={{ marginTop: 12 }}>Suggested stake ₦{unit.toLocaleString('en-NG')} (1u)</Mono>
            {copyError ? <Body style={{ color: theme.loss, marginTop: 8 }}>{copyError}</Body> : null}
            <View style={{ marginTop: 16, gap: 8 }}>
              {copied && code ? (
                <>
                  <Body style={{ color: theme.accent }}>Code copied and bet tracked.</Body>
                  <Button label={`Open ${BOOKIE_LABELS[copyBookie]}`} onPress={() => void openBookie(copyBookie, code)} />
                </>
              ) : (
              <Button
                label={copying ? 'Saving…' : code ? 'Copy & track' : 'Track'}
                disabled={copying}
                onPress={async () => {
                  setCopying(true);
                  setCopyError(null);
                  try {
                    const out = await apiPost<{ code: string | null }>(`/picks/${id}/copy`, { bookie: copyBookie, stakeNaira: unit });
                    void qc.invalidateQueries({ queryKey: ['bets'] });
                    if (out.code) {
                      await copyCode(out.code, { id, kind: 'pick', bookie: copyBookie });
                      setCopied(true);
                    } else {
                      setSheet(false);
                    }
                  } catch (e) {
                    setCopyError((e as Error).message);
                  } finally {
                    setCopying(false);
                  }
                }}
              />
              )}
              <Button
                label="Close"
                variant="outline"
                onPress={() => {
                  setSheet(false);
                  setCopied(false);
                }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}
