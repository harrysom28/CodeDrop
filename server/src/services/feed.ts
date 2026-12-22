import type { FeedCandidate, SourceStats } from '../core/quality.js';
import { shrunkHitRate } from '../core/quality.js';
import { parseLegs } from '../db.js';
import { mapPick } from '../mappers.js';
import { getSupabase, unwrap } from '../supabase.js';
import { presentPick } from './picks.js';

const POOL = 200;

type Viewer = { userId?: string };

/** Settled record per channel handle ("@name"), from every Spotted slip it posted before kickoff. */
export async function channelStats(handles: string[]): Promise<Map<string, SourceStats>> {
  const out = new Map<string, SourceStats>();
  if (handles.length === 0) return out;
  const rows = unwrap(
    await getSupabase().rpc('channel_stats_batch', { p_channels: handles }),
    'channel_stats_batch',
  ) as Array<{ channel: string; settled: number; won: number; profit_units: number }>;
  for (const r of rows ?? []) {
    out.set(r.channel, {
      settled: Number(r.settled),
      won: Number(r.won),
      profitUnits: Number(r.profit_units),
    });
  }
  return out;
}

/** Settled record per tipster id, from locked picks (stake-weighted profit, count-based hit rate). */
export async function tipsterStats(ids: string[]): Promise<Map<string, SourceStats>> {
  const out = new Map<string, SourceStats>();
  if (ids.length === 0) return out;
  const rows = unwrap(
    await getSupabase().rpc('tipster_stats_batch', { p_tipster_ids: ids }),
    'tipster_stats_batch',
  ) as Array<{ tipster_id: string; settled: number; won: number; profit_units: number }>;
  for (const r of rows ?? []) {
    out.set(r.tipster_id, {
      settled: Number(r.settled),
      won: Number(r.won),
      profitUnits: Number(r.profit_units),
    });
  }
  return out;
}

function bestSource(handles: string[], stats: Map<string, SourceStats>): SourceStats | undefined {
  let best: SourceStats | undefined;
  for (const h of handles) {
    const s = stats.get(h);
    if (s && (!best || shrunkHitRate(s) > shrunkHitRate(best))) best = s;
  }
  return best;
}

export async function spottedCandidates(now: Date): Promise<FeedCandidate<Record<string, unknown>>[]> {
  const sb = getSupabase();
  const slips = unwrap(
    await sb
      .from('spotted_slips')
      .select('*, spotted_sightings(source, channel, message_id, url, posted_at, bookie, code)')
      .gt('first_kickoff', now.toISOString())
      .order('created_at', { ascending: false })
      .limit(POOL),
    'spottedCandidates',
  );

  const mapped = (slips ?? []).map((s) => {
    const row = s as Record<string, unknown>;
    const rawSightings = Array.isArray(row.spotted_sightings)
      ? (row.spotted_sightings as Array<Record<string, unknown>>)
      : [];
    const channels = [...new Set(rawSightings.map((x) => String(x.channel)))];
    const fs = row.first_sighting as Record<string, unknown>;
    const legs = parseLegs(row.legs);
    return {
      id: String(row.id),
      row,
      fs,
      legs,
      channels,
      sightings: rawSightings.map((x) => ({
        source: String(x.source),
        channel: String(x.channel),
        messageId: String(x.message_id),
        url: typeof x.url === 'string' ? x.url : undefined,
        postedAt: String(x.posted_at),
        bookie: String(x.bookie),
        code: String(x.code),
      })),
    };
  });

  const handles = [...new Set(mapped.flatMap((m) => m.channels))];
  const stats = await channelStats(handles);

  return mapped.map((m) => ({
    item: {
      id: m.id,
      _id: m.id,
      slipKey: String(m.row.slip_key),
      slip: {
        bookie: String(m.row.bookie),
        code: String(m.row.code),
        legs: m.legs,
      },
      totalOdds: Number(m.row.total_odds),
      firstKickoff: String(m.row.first_kickoff),
      firstSighting: m.fs,
      sightings: m.sightings,
      result: String(m.row.result),
      verification: 'unverified',
      alsoPostedBy: Math.max(0, m.channels.length - 1),
    },
    kind: 'spotted' as const,
    legs: m.legs.map((l) => ({ odds: Number(l.odds) })),
    totalOdds: Number(m.row.total_odds),
    postedAt: new Date(String(m.fs.postedAt ?? m.row.created_at)),
    source: bestSource(m.channels, stats),
  }));
}

export async function pickCandidates(
  opts: { tipsterIds?: string[]; upcomingOnly?: boolean; now: Date },
  viewer: Viewer,
): Promise<FeedCandidate<Record<string, unknown>>[]> {
  const sb = getSupabase();
  let query = sb
    .from('picks')
    .select('*, users!picks_tipster_id_fkey(handle, display_name)')
    .order('locked_at', { ascending: false })
    .limit(POOL);

  if (opts.upcomingOnly !== false) {
    query = query.eq('result', 'pending').gt('first_kickoff', opts.now.toISOString());
  }
  if (opts.tipsterIds) {
    if (opts.tipsterIds.length === 0) return [];
    query = query.in('tipster_id', opts.tipsterIds);
  }

  const rows = unwrap(await query, 'pickCandidates') ?? [];
  const tipsterIds = [...new Set(rows.map((r) => String(r.tipster_id)))];
  const [stats, activeSubTipsters] = await Promise.all([
    tipsterStats(tipsterIds),
    viewer.userId && tipsterIds.length
      ? sb
          .from('subscriptions')
          .select('tipster_id')
          .eq('subscriber_id', viewer.userId)
          .in('tipster_id', tipsterIds)
          .in('status', ['escrow', 'released'])
          .gt('period_end', opts.now.toISOString())
      : Promise.resolve({ data: [] as Array<{ tipster_id: string }> }),
  ]);
  const subscribedSet = new Set((activeSubTipsters.data ?? []).map((s) => String(s.tipster_id)));

  return rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const pick = mapPick(row);
    const author = row.users as { handle?: string | null; display_name?: string | null } | null;
    pick.tipsterHandle = author?.handle ?? author?.display_name ?? null;
    const isOwner = viewer.userId === pick.tipsterId;
    const isSubscriber = subscribedSet.has(pick.tipsterId);
    const presented = presentPick(pick as unknown as Parameters<typeof presentPick>[0], {
      isOwner,
      isSubscriber,
    });
    return {
      item: presented as Record<string, unknown>,
      kind: 'pick' as const,
      legs: pick.legs.map((l) => ({ odds: Number(l.odds) })),
      totalOdds: pick.totalOdds,
      postedAt: new Date(pick.lockedAt),
      source: stats.get(pick.tipsterId),
      hidden: presented.locked,
    };
  });
}

/**
 * Recent winners for the top of the feed. Looks back `hours` first; if nothing won in that
 * window (early days, quiet midweek), widens to 7 days so the strip still has something real.
 */
export async function recentWinners(now: Date, hours = 36, limit = 10) {
  const sb = getSupabase();
  for (const window of [hours, 7 * 24]) {
    const since = new Date(now.getTime() - window * 3600_000).toISOString();
    const [picksRes, spottedRes] = await Promise.all([
      sb
        .from('picks')
        .select('id, total_odds, legs, profit_units, tipster_id, settled_at, verification')
        .eq('result', 'won')
        .eq('visibility', 'public')
        .gte('settled_at', since)
        .order('total_odds', { ascending: false })
        .limit(limit),
      sb
        .from('spotted_slips')
        .select('id, total_odds, legs, first_sighting, settled_at')
        .eq('result', 'won')
        .gte('settled_at', since)
        .order('total_odds', { ascending: false })
        .limit(limit),
    ]);
    const picks = picksRes.data ?? [];
    const spotted = spottedRes.data ?? [];
    const items = [
      ...picks.map((p) => ({
        kind: 'pick' as const,
        _id: p.id,
        id: p.id,
        totalOdds: Number(p.total_odds),
        legs: Array.isArray(p.legs) ? p.legs.length : 0,
        profitUnits: Number(p.profit_units),
        tipsterId: p.tipster_id,
        settledAt: p.settled_at,
        verification: p.verification,
      })),
      ...spotted.map((s) => {
        const fs = (s.first_sighting as Record<string, unknown>) ?? {};
        return {
          kind: 'spotted' as const,
          _id: s.id,
          id: s.id,
          totalOdds: Number(s.total_odds),
          legs: Array.isArray(s.legs) ? s.legs.length : 0,
          channel: fs.channel,
          url: fs.url,
          code: fs.code,
          bookie: fs.bookie,
          settledAt: s.settled_at,
          verification: 'unverified',
        };
      }),
    ]
      .sort((a, b) => Number(b.kind === 'pick') - Number(a.kind === 'pick') || b.totalOdds - a.totalOdds)
      .slice(0, limit);
    if (items.length) return { windowHours: window, items };
  }
  return { windowHours: 7 * 24, items: [] };
}
