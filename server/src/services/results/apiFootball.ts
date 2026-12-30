import { settleMarket, type Scoreline } from '../../core/markets.js';
import { teamsMatch } from '../../core/teams.js';
import type { Leg, LegResult } from '../../core/types.js';
import type { ResultsProvider } from '../settle.js';

/**
 * API-Football (api-sports.io) results provider. Needs API_FOOTBALL_KEY.
 * Fixtures are matched by both team names, home and away, close to the kickoff we were given.
 */

interface Goals {
  home: number | null;
  away: number | null;
}

export interface ApiFootballFixture {
  fixture: { id: number; timestamp: number; status: { short: string } };
  teams: { home: { name: string }; away: { name: string } };
  /** Includes extra time, so only usable for games that ended in 90 minutes. */
  goals: Goals;
  score?: { halftime?: Goals; fulltime?: Goals };
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface ApiFootballOpts {
  apiKey: string;
  fetchFn?: FetchLike;
  baseUrl?: string;
  now?: () => Date;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Under the worker's 10-minute interval, so every settlement run sees fresh scores. */
export const FIXTURE_TTL_MS = 8 * MINUTE;
/** Days with nothing left to change. Kept long because API-Football's free plan is 100 requests a day. */
const FINAL_DAY_TTL_MS = 6 * HOUR;
/** Stops one run asking again for every leg of a day that just failed. */
const FAILURE_TTL_MS = MINUTE;
/** A postponed or abandoned game is void unless it is played within this long of its original kickoff. */
export const VOID_AFTER_MS = 48 * HOUR;
/** No game has finished this soon after kickoff, so don't spend a request on it. */
const SHORTEST_GAME_MS = 100 * MINUTE;
/** How much earlier than advertised a game may have been moved and still be the same game. */
const MOVED_EARLIER_MS = 12 * HOUR;

const PLAYED = new Set(['FT', 'AET', 'PEN']);
/** Postponed, cancelled, abandoned, suspended, interrupted, awarded, walkover. */
export const CALLED_OFF = new Set(['PST', 'CANC', 'ABD', 'SUSP', 'INT', 'AWD', 'WO']);

const statusOf = (f: ApiFootballFixture) => f.fixture.status.short;
const kickoffOf = (f: ApiFootballFixture) => f.fixture.timestamp * 1000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The 90-minute score, or undefined when the provider hasn't given one we can trust. */
export function regulationScore(f: ApiFootballFixture): Scoreline | undefined {
  if (!PLAYED.has(statusOf(f))) return undefined;
  const full = f.score?.fulltime;
  const goals = full?.home != null && full.away != null ? full : statusOf(f) === 'FT' ? f.goals : undefined;
  if (goals?.home == null || goals.away == null) return undefined;
  return { home: goals.home, away: goals.away, finished: true };
}

export function apiFootballProvider(opts: ApiFootballOpts): ResultsProvider {
  const fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  const base = opts.baseUrl ?? 'https://v3.football.api-sports.io';
  const now = () => (opts.now?.() ?? new Date()).getTime();
  const cache = new Map<string, { expires: number; list?: ApiFootballFixture[]; error?: Error }>();

  async function fetchDay(day: string): Promise<ApiFootballFixture[]> {
    const res = await fetchFn(`${base}/fixtures?date=${day}`, { headers: { 'x-apisports-key': opts.apiKey } });
    if (!res.ok) throw new Error(`API-Football ${day}: HTTP ${res.status}`);
    const json = (await res.json()) as { response?: ApiFootballFixture[]; errors?: unknown };
    // A bad key or a used-up quota comes back as HTTP 200 with `errors` filled in and no fixtures.
    if (json.errors && Object.keys(json.errors).length) {
      throw new Error(`API-Football ${day}: ${JSON.stringify(json.errors).slice(0, 200)}`);
    }
    if (!Array.isArray(json.response)) throw new Error(`API-Football ${day}: unexpected response`);
    return json.response;
  }

  /** Throws when the day can't be loaded, so the run is recorded as failed instead of quietly stalling. */
  async function fixturesForDay(day: string): Promise<ApiFootballFixture[]> {
    const at = now();
    const hit = cache.get(day);
    if (hit && hit.expires > at) {
      if (hit.error) throw hit.error;
      return hit.list!;
    }
    for (const [key, entry] of cache) if (entry.expires <= at) cache.delete(key);
    try {
      const list = await fetchDay(day);
      const over = at > Date.parse(`${day}T00:00:00Z`) + 24 * HOUR + VOID_AFTER_MS;
      const final = over || (list.length > 0 && list.every((f) => PLAYED.has(statusOf(f))));
      cache.set(day, { expires: at + (final ? FINAL_DAY_TTL_MS : FIXTURE_TTL_MS), list });
      return list;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      cache.set(day, { expires: at + FAILURE_TTL_MS, error });
      throw error;
    }
  }

  /** This leg's game, wherever it now sits between just before the original kickoff and the void window. */
  async function findFixture(leg: Leg): Promise<ApiFootballFixture | undefined> {
    const kickoff = leg.kickoff.getTime();
    const latest = Math.min(kickoff + VOID_AFTER_MS, now());
    let calledOff: ApiFootballFixture | undefined;
    for (let day = Date.parse(`${dayOf(kickoff)}T00:00:00Z`); day <= latest; day += 24 * HOUR) {
      const matches = (await fixturesForDay(dayOf(day)))
        .filter(
          (f) =>
            teamsMatch(f.teams.home.name, leg.homeTeam) &&
            teamsMatch(f.teams.away.name, leg.awayTeam) &&
            kickoffOf(f) >= kickoff - MOVED_EARLIER_MS &&
            kickoffOf(f) <= kickoff + VOID_AFTER_MS,
        )
        .sort((a, b) => Math.abs(kickoffOf(a) - kickoff) - Math.abs(kickoffOf(b) - kickoff));
      const on = matches.find((f) => !CALLED_OFF.has(statusOf(f)));
      if (on) return on;
      calledOff ??= matches[0];
    }
    return calledOff;
  }

  return {
    async legResult(leg: Leg): Promise<LegResult> {
      const age = now() - leg.kickoff.getTime();
      if (age < SHORTEST_GAME_MS) return 'pending';
      const fixture = await findFixture(leg);
      // Not found could just be a team name we don't recognise, so it waits for a person, never void.
      if (!fixture) return 'pending';
      if (CALLED_OFF.has(statusOf(fixture))) return age >= VOID_AFTER_MS ? 'void' : 'pending';
      const score = regulationScore(fixture);
      return score ? settleMarket(leg.market, leg.selection, score) : 'pending';
    },
    // API-Football odds-at-close are a paid add-on; never guess — leave undefined.
    async closingOdds() {
      return undefined;
    },
  };
}
