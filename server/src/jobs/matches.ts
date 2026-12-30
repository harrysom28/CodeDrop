import {
  bestPick,
  blend,
  expectedGoals,
  goalChances,
  marketChances,
  matchOptions,
  recentForm,
  type MarketOdds,
  type Option,
} from '../core/forecast.js';
import { settleOption } from '../core/houseMarkets.js';
import type { LegResult } from '../core/types.js';
import { settlePointsPlays } from '../services/points.js';
import type { FeedMatch, MatchFeed } from '../services/results/matchFeed.js';
import { VOID_AFTER_MS } from '../services/results/apiFootball.js';
import { fetchAll, getSupabase, unwrap } from '../supabase.js';

/** The match agent: collects real games, forecasts them, then settles them once they are played. */

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** How far ahead games are listed, and how far ahead bookmaker odds are worth asking for. */
const LIST_AHEAD_MS = 7 * DAY;
const ODDS_AHEAD_MS = 3 * DAY;
const SHORTEST_GAME_MS = 105 * 60_000;

async function recordRun(job: string, now: Date, errors: string[], detail: Record<string, unknown>) {
  unwrap(
    await getSupabase()
      .from('job_runs')
      .insert({ job, finished_at: now.toISOString(), ok: !errors.length, detail: { ...detail, errors: errors.slice(0, 20) } }),
    `${job} job_runs insert`,
  );
}

/** Loads each league's games, forecasts the upcoming ones and saves them. One bad league never stops the rest. */
export async function refreshMatches(feed: MatchFeed, now = new Date()) {
  const errors: string[] = [];
  let saved = 0;
  for (const league of feed.leagues) {
    try {
      saved += await refreshLeague(feed, league, now);
    } catch (err) {
      errors.push(`league ${league}: ${(err as Error).message}`);
    }
  }
  await recordRun('matches', now, errors, { saved });
  return { saved, failed: errors.length, errors };
}

async function refreshLeague(feed: MatchFeed, league: number, now: Date): Promise<number> {
  const { matches, history } = await feed.season(league, now);
  const upcoming = matches.filter(
    (m) => m.status === 'scheduled' && m.kickoff > now && m.kickoff.getTime() < now.getTime() + LIST_AHEAD_MS,
  );
  if (!upcoming.length) return 0;

  const odds = new Map<string, MarketOdds>();
  const soon = upcoming.filter((m) => m.kickoff.getTime() < now.getTime() + ODDS_AHEAD_MS);
  for (const day of new Set(soon.map((m) => m.kickoff.toISOString().slice(0, 10)))) {
    for (const [id, o] of await feed.odds(league, day, now)) odds.set(id, o);
  }

  await retireMovedGames(upcoming);
  const rows = upcoming.map((m) => {
    const price = odds.get(m.sourceId);
    const goals = expectedGoals(m.homeTeam, m.awayTeam, history, now);
    const model = goals && goalChances(goals);
    const chances = price ? blend(marketChances(price), model) : (model ?? {});
    const options = matchOptions(m, price, chances);
    return {
      source_id: m.sourceId,
      league: m.league,
      country: m.country ?? null,
      home_team: m.homeTeam,
      away_team: m.awayTeam,
      kickoff: m.kickoff.toISOString(),
      odds: price ? { ...price, extra: undefined } : null,
      options,
      form: { home: recentForm(m.homeTeam, history, now), away: recentForm(m.awayTeam, history, now) },
      pick: bestPick(options) ?? null,
      updated_at: now.toISOString(),
    };
  });
  unwrap(await getSupabase().from('fixtures').upsert(rows, { onConflict: 'source_id' }), 'fixtures upsert');
  return rows.length;
}

/**
 * A game moved by more than two days is a different bet: what was played on the old date is void, as with
 * a postponement, and the new date starts afresh.
 */
async function retireMovedGames(upcoming: FeedMatch[]) {
  const sb = getSupabase();
  const known =
    unwrap(await sb.from('fixtures').select('id, source_id, kickoff').in('source_id', upcoming.map((m) => m.sourceId)), 'fixtures known') ?? [];
  for (const row of known) {
    const next = upcoming.find((m) => m.sourceId === row.source_id)!;
    if (Math.abs(next.kickoff.getTime() - Date.parse(String(row.kickoff))) <= VOID_AFTER_MS) continue;
    unwrap(
      await sb
        .from('fixtures')
        .update({ status: 'void', pick_result: 'void', source_id: `${row.source_id}:moved:${row.kickoff}` })
        .eq('id', row.id),
      'fixture moved',
    );
  }
}

/** Fetches results for games that should be over, then pays out house bets and challenges on them. */
export async function settleMatches(feed: MatchFeed, now = new Date()) {
  const sb = getSupabase();
  const errors: string[] = [];
  let finished = 0;
  try {
    const due = await fetchAll(
      (from, to) =>
        sb
          .from('fixtures')
          .select('id, source_id, kickoff, pick')
          .eq('status', 'scheduled')
          .lt('kickoff', new Date(now.getTime() - SHORTEST_GAME_MS).toISOString())
          .order('kickoff')
          .order('id')
          .range(from, to),
      'fixtures due',
    );
    const latest = new Map((due.length ? await feed.byId(due.map((d) => String(d.source_id))) : []).map((m) => [m.sourceId, m]));
    for (const row of due) {
      const m = latest.get(String(row.source_id));
      if (!m) continue;
      const kickoff = Date.parse(String(row.kickoff));
      const late = now.getTime() - kickoff >= VOID_AFTER_MS;
      if (m.status === 'finished') {
        const pick = row.pick as Option | null;
        const score = { home: m.homeGoals!, away: m.awayGoals!, halfTime: m.halfTime };
        const pickResult: LegResult = pick ? settleOption(pick.market, pick.selection, score) : 'void';
        unwrap(
          await sb
            .from('fixtures')
            .update({ status: 'finished', home_goals: score.home, away_goals: score.away,
              ht_home_goals: score.halfTime?.home ?? null, ht_away_goals: score.halfTime?.away ?? null, pick_result: pickResult })
            .eq('id', row.id)
            .eq('status', 'scheduled'),
          'fixture finish',
        );
        finished++;
      } else if (late && (m.status === 'called_off' || m.kickoff.getTime() - kickoff > VOID_AFTER_MS)) {
        unwrap(await sb.from('fixtures').update({ status: 'void', pick_result: 'void' }).eq('id', row.id), 'fixture void');
        finished++;
      }
    }
  } catch (err) {
    errors.push(`results: ${(err as Error).message}`);
  }
  // Runs even when nothing new finished, so a payout that failed last time is tried again.
  const paid = await settlePointsPlays(now);
  errors.push(...paid.errors);
  await recordRun('match_results', now, errors, { finished, settled: paid.settled });
  return { finished, settled: paid.settled, failed: errors.length, errors };
}

