import type { ResolverRegistry } from '../core/bookies/registry.js';
import type { Bookie, Leg } from '../core/types.js';
import { parseLegs } from '../db.js';
import { fetchAll, getSupabase } from '../supabase.js';

/**
 * Closing prices for CLV. Shortly before each game kicks off, look the pick's code up again, past the
 * cache, and store the prices. Without a price from the last hour before kickoff, CLV stays
 * undefined — never invent it. Off unless ODDS_SNAPSHOTS_ENABLED, because lookups can cost money.
 */
const LOOK_AHEAD_MS = 20 * 60_000;
const CLOSING_WINDOW_MS = 60 * 60_000;

export async function snapshotOpenPickOdds(registry: ResolverRegistry, now = new Date()) {
  const sb = getSupabase();
  let snapped = 0;
  const open = await fetchAll(
    (from, to) =>
      sb
        .from('picks')
        .select('id, code, bookie, legs')
        .eq('result', 'pending')
        .eq('source_verified', true)
        .lte('first_kickoff', new Date(now.getTime() + LOOK_AHEAD_MS).toISOString())
        .order('id')
        .range(from, to),
    'odds snapshot picks load',
  );

  for (const pick of open) {
    if (!pick.code || !pick.bookie) continue;
    const startsSoon = parseLegs(pick.legs).some((l) => {
      const wait = l.kickoff.getTime() - now.getTime();
      return wait > 0 && wait <= LOOK_AHEAD_MS;
    });
    if (!startsSoon) continue;
    try {
      const slip = await registry.resolve(String(pick.code), pick.bookie as Bookie, { fresh: true });
      if (!slip) continue;
      const { error: insertErr } = await sb.from('odds_snapshots').insert({
        pick_id: pick.id,
        bookie: pick.bookie,
        code: pick.code,
        captured_at: now.toISOString(),
        legs: slip.legs.map((l) => ({
          eventId: l.eventId,
          market: l.market,
          selection: l.selection,
          odds: l.odds,
          kickoff: l.kickoff.toISOString(),
        })),
      });
      if (!insertErr) snapped++;
    } catch {
      // Bookie down — skip this pick this round.
    }
  }
  return snapped;
}

/** Attach the last pre-kickoff snapshot odds onto legs that lack closingOdds. */
export async function applyClosingOddsFromSnapshots(pickId: string, legs: Leg[]): Promise<Leg[]> {
  const { data: snaps, error } = await getSupabase()
    .from('odds_snapshots')
    .select('captured_at, legs')
    .eq('pick_id', pickId)
    .order('captured_at', { ascending: false })
    .limit(100);
  if (error || !snaps?.length) return legs;

  return legs.map((leg) => {
    if (leg.closingOdds != null) return leg;
    for (const snap of snaps) {
      const early = leg.kickoff.getTime() - new Date(String(snap.captured_at)).getTime();
      if (early <= 0 || early > CLOSING_WINDOW_MS) continue;
      const snapLegs = Array.isArray(snap.legs) ? (snap.legs as Array<Record<string, unknown>>) : [];
      const match = snapLegs.find(
        (l) =>
          String(l.eventId ?? '') === leg.eventId &&
          String(l.market ?? '').toLowerCase() === leg.market.toLowerCase() &&
          String(l.selection ?? '').toLowerCase() === leg.selection.toLowerCase(),
      );
      if (match?.odds != null) return { ...leg, closingOdds: Number(match.odds) };
    }
    return leg;
  });
}
