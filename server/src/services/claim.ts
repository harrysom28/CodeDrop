import { randomBytes } from 'node:crypto';
import { scoreTotals } from '../core/ranking.js';
import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

const VERIFY_RE = /\bcodedrop-verify\s+([A-Z0-9]{4,12})\b/i;

export function newClaimToken(): string {
  return randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
}

export function claimVerifyLine(token: string): string {
  return `codedrop-verify ${token}`;
}

export function extractClaimToken(text: string): string | undefined {
  const m = text.match(VERIFY_RE);
  return m?.[1]?.toUpperCase();
}

export async function startChannelClaim(username: string, userId: string) {
  const sb = getSupabase();
  const handle = username.replace(/^@/, '').toLowerCase();
  const channel = unwrap(
    await sb
      .from('channels')
      .select('id, enabled, opted_out, claimed_by')
      .eq('source', 'telegram')
      .eq('username', handle)
      .maybeSingle(),
    'channels find',
  );
  if (!channel || channel.opted_out || !channel.enabled) {
    throw new HttpError(404, 'Channel not tracked or has opted out');
  }
  if (channel.claimed_by && channel.claimed_by !== userId) {
    throw new HttpError(409, 'This channel is already claimed');
  }
  const token = newClaimToken();
  unwrap(
    await sb
      .from('channels')
      .update({ claim_token: token, claim_requested_by: userId })
      .eq('id', channel.id),
    'channels start claim',
  );
  return {
    username: handle,
    token,
    verifyLine: claimVerifyLine(token),
    instructions: [
      'Post the verify line exactly as shown in your channel.',
      'We watch public posts only — no private groups.',
      'Claiming usually completes within a minute of the post appearing.',
    ],
  };
}

export async function completeClaim(
  channelUsername: string,
  text: string,
): Promise<{ claimed: boolean; userId?: string }> {
  const token = extractClaimToken(text);
  if (!token) return { claimed: false };
  const sb = getSupabase();
  const handle = channelUsername.replace(/^@/, '').toLowerCase();
  const channel = unwrap(
    await sb
      .from('channels')
      .select('id, claimed_by, claim_requested_by')
      .eq('source', 'telegram')
      .eq('username', handle)
      .eq('claim_token', token)
      .neq('opted_out', true)
      .maybeSingle(),
    'channels complete claim lookup',
  );
  if (!channel?.claim_requested_by) return { claimed: false };
  if (channel.claimed_by) return { claimed: true, userId: String(channel.claimed_by) };

  unwrap(
    await sb
      .from('channels')
      .update({ claimed_by: channel.claim_requested_by, claim_token: null })
      .eq('id', channel.id),
    'channels complete claim update',
  );
  return { claimed: true, userId: String(channel.claim_requested_by) };
}

export async function channelRecordFor(username: string) {
  const handle = `@${username.replace(/^@/, '').toLowerCase()}`;
  const [t] = unwrap(await getSupabase().rpc('channel_totals', { p_channel: handle }), 'channel_totals') as Array<{
    settled: number;
    won: number;
    profit: number;
    max_drawdown: number;
  }>;
  const settled = t?.settled ?? 0;
  return {
    channel: handle,
    label: 'Spotted history',
    note: 'Spotted history is kept separate from locked picks and never mixed into leaderboard ranking.',
    ...scoreTotals(handle, { settled, staked: settled, profit: t?.profit ?? 0, maxDrawdown: t?.max_drawdown ?? 0 }),
    hitRate: t && settled ? t.won / settled : null,
  };
}
