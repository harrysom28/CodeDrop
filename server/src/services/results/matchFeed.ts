import type { MarketOdds, PlayedMatch } from '../../core/forecast.js';
import { extraPrices } from '../../core/houseMarkets.js';
import { regulationScore, CALLED_OFF, type ApiFootballFixture, type FetchLike } from './apiFootball.js';

/** Real fixtures, results and bookmaker odds for the match agent, from API-Football. */

export interface FeedMatch {
  sourceId: string;
  league: string;
  country?: string;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  status: 'scheduled' | 'started' | 'finished' | 'called_off';
  /** 90-minute goals, once finished. */
  homeGoals?: number;
  awayGoals?: number;
  halfTime?: { home: number; away: number };
}

export interface MatchFeed {
  leagues: number[];
  /** Every game of the league's current season, and last season's results for early-season form. */
  season(league: number, now: Date): Promise<{ matches: FeedMatch[]; history: PlayedMatch[] }>;
  /** Average odds by game, for one league and day (UTC). */
  odds(league: number, day: string, now: Date): Promise<Map<string, MarketOdds>>;
  /** Up-to-date versions of these games. */
  byId(sourceIds: string[]): Promise<FeedMatch[]>;
}

interface LeagueFixture extends ApiFootballFixture {
  league: { name: string; country?: string };
}
interface OddsRow {
  fixture: { id: number };
  bookmakers: Array<{ bets: Array<{ id: number; values: Array<{ value: string | number; odd: string }> }> }>;
}

const MATCH_WINNER = 1;
const GOALS_OVER_UNDER = 5;
const IDS_PER_REQUEST = 20;
const NOT_STARTED = new Set(['NS', 'TBD']);

const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Averages every bookmaker that prices all three results; one bookmaker's slip-up shouldn't set our odds. */
export function averageOdds(row: OddsRow): MarketOdds | undefined {
  const results: number[][] = [];
  const goals: number[][] = [];
  const read = (values: Array<{ value: string | number; odd: string }>, names: string[]) => {
    const odds = names.map((n) => Number(values.find((v) => String(v.value) === n)?.odd));
    return odds.every((o) => Number.isFinite(o) && o > 1) ? odds : undefined;
  };
  for (const b of row.bookmakers) {
    for (const bet of b.bets) {
      const three = bet.id === MATCH_WINNER && read(bet.values, ['Home', 'Draw', 'Away']);
      if (three) results.push(three);
      const two = bet.id === GOALS_OVER_UNDER && read(bet.values, ['Over 2.5', 'Under 2.5']);
      if (two) goals.push(two);
    }
  }
  if (!results.length) return undefined;
  const at = (rows: number[][], i: number) => average(rows.map((r) => r[i]!));
  return {
    home: at(results, 0),
    draw: at(results, 1),
    away: at(results, 2),
    ...(goals.length ? { over25: at(goals, 0), under25: at(goals, 1) } : {}),
    extra: extraPrices(row.bookmakers),
  };
}

function toMatch(f: LeagueFixture): FeedMatch {
  const short = f.fixture.status.short;
  const score = regulationScore(f);
  const half = f.score?.halftime;
  return {
    sourceId: `af:${f.fixture.id}`,
    league: f.league.name,
    country: f.league.country,
    homeTeam: f.teams.home.name,
    awayTeam: f.teams.away.name,
    kickoff: new Date(f.fixture.timestamp * 1000),
    status: score ? 'finished' : CALLED_OFF.has(short) ? 'called_off' : NOT_STARTED.has(short) ? 'scheduled' : 'started',
    homeGoals: score?.home,
    awayGoals: score?.away,
    ...(score && half?.home != null && half.away != null ? { halfTime: { home: half.home, away: half.away } } : {}),
  };
}

export function apiFootballFeed(opts: { apiKey: string; leagues: number[]; fetchFn?: FetchLike; baseUrl?: string }): MatchFeed {
  const fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  const base = opts.baseUrl ?? 'https://v3.football.api-sports.io';
  /** Asked once a day: Europe names a season by the year it starts, the NPFL by the year it ends. */
  const currentSeasons = new Map<string, number>();
  /** Last season never changes, so one request each is enough while the worker runs. */
  const finishedSeasons = new Map<string, LeagueFixture[]>();

  async function get<T>(path: string): Promise<{ response: T[]; pages: number }> {
    const res = await fetchFn(`${base}${path}`, { headers: { 'x-apisports-key': opts.apiKey } });
    if (!res.ok) throw new Error(`API-Football ${path}: HTTP ${res.status}`);
    const json = (await res.json()) as { response?: T[]; errors?: unknown; paging?: { total?: number } };
    // A bad key, a used-up quota or a season outside the plan comes back as HTTP 200 with `errors`.
    if (json.errors && Object.keys(json.errors).length) {
      throw new Error(`API-Football ${path}: ${JSON.stringify(json.errors).slice(0, 200)}`);
    }
    if (!Array.isArray(json.response)) throw new Error(`API-Football ${path}: unexpected response`);
    return { response: json.response, pages: json.paging?.total ?? 1 };
  }

  async function seasonOf(league: number, now: Date): Promise<number> {
    const key = `${league}:${now.toISOString().slice(0, 10)}`;
    const known = currentSeasons.get(key);
    if (known) return known;
    const [found] = (await get<{ seasons: Array<{ year: number; current: boolean }> }>(`/leagues?id=${league}&current=true`)).response;
    const year = found?.seasons.find((s) => s.current)?.year;
    if (!year) throw new Error(`API-Football has no current season for league ${league}`);
    currentSeasons.set(key, year);
    return year;
  }

  return {
    leagues: opts.leagues,
    async season(league, now) {
      const year = await seasonOf(league, now);
      const current = (await get<LeagueFixture>(`/fixtures?league=${league}&season=${year}`)).response;
      const key = `${league}:${year - 1}`;
      if (!finishedSeasons.has(key)) {
        finishedSeasons.set(key, (await get<LeagueFixture>(`/fixtures?league=${league}&season=${year - 1}`)).response);
      }
      const matches = current.map(toMatch);
      const history = [...finishedSeasons.get(key)!.map(toMatch), ...matches].flatMap((m) =>
        m.homeGoals === undefined || m.awayGoals === undefined
          ? []
          : [{ homeTeam: m.homeTeam, awayTeam: m.awayTeam, kickoff: m.kickoff, homeGoals: m.homeGoals, awayGoals: m.awayGoals }],
      );
      return { matches, history };
    },
    async odds(league, day, now) {
      const out = new Map<string, MarketOdds>();
      const season = await seasonOf(league, now);
      for (let page = 1, pages = 1; page <= pages; page++) {
        const got = await get<OddsRow>(`/odds?league=${league}&season=${season}&date=${day}&page=${page}`);
        pages = got.pages;
        for (const row of got.response) {
          const odds = averageOdds(row);
          if (odds) out.set(`af:${row.fixture.id}`, odds);
        }
      }
      return out;
    },
    async byId(sourceIds) {
      const out: FeedMatch[] = [];
      for (let i = 0; i < sourceIds.length; i += IDS_PER_REQUEST) {
        const ids = sourceIds.slice(i, i + IDS_PER_REQUEST).map((s) => s.replace('af:', ''));
        out.push(...(await get<LeagueFixture>(`/fixtures?ids=${ids.join('-')}`)).response.map(toMatch));
      }
      return out;
    },
  };
}
