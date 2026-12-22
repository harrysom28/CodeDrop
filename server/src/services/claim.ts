import { randomBytes } from 'node:crypto';
import { scoreTipster } from '../core/ranking.js';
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
  const sb = getSupabase();
  const rows = unwrap(
    await sb
      .from('spotted_sightings')
      .select('spotted_slip_id, spotted_slips!inner(result, total_odds)')
      .eq('channel', handle)
      .in('spotted_slips.result', ['won', 'lost']),
    'channel record query',
  ) as Array<{
    spotted_slip_id: string;
    spotted_slips: { result: string; total_odds: number } | { result: string; total_odds: number }[];
  }>;

  const seen = new Set<string>();
  const slips: Array<{ result: string; totalOdds: number }> = [];
  for (const r of rows ?? []) {
    if (seen.has(r.spotted_slip_id)) continue;
    seen.add(r.spotted_slip_id);
    const s = Array.isArray(r.spotted_slips) ? r.spotted_slips[0] : r.spotted_slips;
    if (s) slips.push({ result: s.result, totalOdds: Number(s.total_odds) });
  }

  const stats = slips.map((s) => ({
    stakeUnits: 1,
    profitUnits: s.result === 'won' ? s.totalOdds - 1 : -1,
  }));
  const score = scoreTipster(handle, stats);
  const hits = slips.filter((s) => s.result === 'won').length;
  return {
    channel: handle,
    label: 'Spotted history',
    note: 'Spotted history is kept separate from locked picks and never mixed into leaderboard ranking.',
    ...score,
    hitRate: slips.length ? hits / slips.length : null,
  };
}
