import { createHash, randomInt } from 'node:crypto';
import { scoreTotals } from '../core/ranking.js';
import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

const VERIFY_RE = /\bcodedrop-verify\s+([A-Z0-9]{12})\b/i;
const TOKEN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CLAIM_TTL_MS = 24 * 3600_000;

export function newClaimToken(): string {
  return Array.from({ length: 12 }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join('');
}

/** Only the hash is stored, so reading the database doesn't let anyone claim a channel. */
export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token.toUpperCase()).digest('hex');
}

export function claimVerifyLine(token: string): string {
  return `codedrop-verify ${token}`;
}

export function extractClaimToken(text: string): string | undefined {
  const m = text.match(VERIFY_RE);
  return m?.[1]?.toUpperCase();
}

export async function startChannelClaim(username: string, userId: string, now = new Date()) {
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
  if (channel.claimed_by) {
    throw new HttpError(409, channel.claimed_by === userId ? 'You have already claimed this channel' : 'This channel is already claimed');
  }
  const token = newClaimToken();
  const expiresAt = new Date(now.getTime() + CLAIM_TTL_MS).toISOString();
  // Starting again replaces your earlier token; other people's claims are untouched.
  unwrap(
    await sb.from('channel_claims').upsert(
      {
        channel_id: channel.id,
        user_id: userId,
        token_hash: hashClaimToken(token),
        created_at: now.toISOString(),
        expires_at: expiresAt,
        used_at: null,
      },
      { onConflict: 'channel_id,user_id' },
    ),
    'channel claim start',
  );
  return {
    username: handle,
    token,
    verifyLine: claimVerifyLine(token),
    expiresAt,
    instructions: [
      'Post the verify line exactly as shown in your channel within 24 hours.',
      'We watch public posts only — no private groups.',
      'Claiming usually completes within a minute of the post appearing.',
    ],
  };
}

/** Uses up the token in a channel post, if it holds a valid one. Each token works once. */
export async function completeClaim(
  channelUsername: string,
  text: string,
  postedAt = new Date(),
): Promise<{ claimed: boolean; userId?: string }> {
  const token = extractClaimToken(text);
  if (!token) return { claimed: false };
  const userId = unwrap(
    await getSupabase().rpc('complete_channel_claim', {
      p_username: channelUsername.replace(/^@/, '').toLowerCase(),
      p_token_hash: hashClaimToken(token),
      p_posted_at: postedAt.toISOString(),
    }),
    'complete_channel_claim',
  ) as string | null;
  return userId ? { claimed: true, userId } : { claimed: false };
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
