import type { ResolverRegistry } from '../core/bookies/registry.js';
import type { Bookie, Leg } from '../core/types.js';
import { getSupabase } from '../supabase.js';

/**
 * Every 15 minutes, re-resolve open picks that still have a booking code and store the
 * current prices. The last snapshot taken before each leg's kickoff becomes closingOdds
 * for CLV. If we never got a pre-kickoff price, CLV stays undefined — never invent it.
 */

export async function snapshotOpenPickOdds(registry: ResolverRegistry, now = new Date()) {
  const sb = getSupabase();
  let snapped = 0;
  const { data: open, error } = await sb
    .from('picks')
    .select('id, code, bookie')
    .eq('result', 'pending')
    .gt('first_kickoff', now.toISOString())
    .not('code', 'is', null)
    .not('bookie', 'is', null)
    .limit(200);
  if (error) throw new Error(`odds snapshot picks load: ${error.message}`);

  for (const pick of open) {
    if (!pick.code || !pick.bookie) continue;
    try {
      const slip = await registry.resolve(String(pick.code), pick.bookie as Bookie);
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
      if (new Date(String(snap.captured_at)).getTime() >= leg.kickoff.getTime()) continue;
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
