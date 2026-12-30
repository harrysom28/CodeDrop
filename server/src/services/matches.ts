import {
  formFacts,
  slipForOdds,
  slipOfGames,
  type FormGame,
  type MarketOdds,
  type Option,
  type Slip,
  type SlipGame,
} from '../core/forecast.js';
import { lagosDate } from '../core/fixtureKey.js';
import { outcomeKey } from '../core/markets.js';
import { teamsMatch } from '../core/teams.js';
import { parseLegs } from '../db.js';
import { HttpError } from '../errors.js';
import { fetchAll, getSupabase, isUuid, unwrap } from '../supabase.js';

const DAY = 86_400_000;

export interface Fixture {
  id: string;
  league: string;
  country: string | null;
  homeTeam: string;
  awayTeam: string;
  kickoff: string;
  status: 'scheduled' | 'finished' | 'void';
  homeGoals: number | null;
  awayGoals: number | null;
  halfTime: { home: number; away: number } | null;
  odds: MarketOdds | null;
  options: Option[];
  form: { home?: FormGame[]; away?: FormGame[] };
  pick: Option | null;
  pickResult: string;
  updatedAt: string;
}

export function mapFixture(r: Record<string, unknown>): Fixture {
  return {
    id: String(r.id),
    league: String(r.league),
    country: (r.country as string | null) ?? null,
    homeTeam: String(r.home_team),
    awayTeam: String(r.away_team),
    kickoff: String(r.kickoff),
    status: r.status as Fixture['status'],
    homeGoals: (r.home_goals as number | null) ?? null,
    awayGoals: (r.away_goals as number | null) ?? null,
    halfTime: r.ht_home_goals == null ? null : { home: Number(r.ht_home_goals), away: Number(r.ht_away_goals) },
    odds: (r.odds as MarketOdds | null) ?? null,
    options: (r.options as Option[] | null) ?? [],
    form: (r.form as Fixture['form'] | null) ?? {},
    pick: (r.pick as Option | null) ?? null,
    pickResult: String(r.pick_result),
    updatedAt: String(r.updated_at),
  };
}

/** Bet types shown in the match list. The rest come with a match's own page, which keeps the list light. */
const LISTED = new Set(['1X2', 'Double Chance', 'Over/Under', 'Both Teams to Score', 'Draw No Bet', '1st Half Result']);
export const listedOptions = (f: Pick<Fixture, 'options'>) => f.options.filter((o) => LISTED.has(o.market));

export async function upcomingFixtures(now = new Date()): Promise<Fixture[]> {
  const rows = await fetchAll(
    (from, to) =>
      getSupabase()
        .from('fixtures')
        .select('*')
        .eq('status', 'scheduled')
        .gt('kickoff', now.toISOString())
        .order('kickoff')
        .order('id')
        .range(from, to),
    'fixtures upcoming',
  );
  return rows.map(mapFixture);
}

/** Those of these games that haven't started. */
export async function fixturesByIds(ids: string[]): Promise<Fixture[]> {
  const wanted = ids.filter(isUuid);
  if (!wanted.length) return [];
  const rows = unwrap(
    await getSupabase().from('fixtures').select('*').in('id', wanted).eq('status', 'scheduled').gt('kickoff', new Date().toISOString()),
    'fixtures by id',
  );
  return (rows ?? []).map(mapFixture);
}

export async function fixtureById(id: string): Promise<Fixture> {
  const row = isUuid(id)
    ? unwrap(await getSupabase().from('fixtures').select('*').eq('id', id).maybeSingle(), 'fixture')
    : null;
  if (!row) throw new HttpError(404, 'Match not found');
  return mapFixture(row);
}

/** How our picks have done. Chances we gave are averaged beside the results, so people can compare them. */
export async function agentRecord() {
  const rows = await fetchAll(
    (from, to) =>
      getSupabase()
        .from('fixtures')
        .select('pick, pick_result')
        .in('pick_result', ['won', 'lost'])
        .order('kickoff')
        .order('id')
        .range(from, to),
    'agent record',
  );
  const won = rows.filter((r) => r.pick_result === 'won').length;
  const expected = rows.reduce((a, r) => a + (r.pick as Option).chance, 0);
  return { settled: rows.length, won, expectedRate: rows.length ? expected / rows.length : null };
}

/** Builds a slip from upcoming games: a number of likeliest picks, or whatever reaches the odds asked for. */
export async function buildSlip(want: { games: number } | { odds: number }, now = new Date()) {
  const fixtures = await upcomingFixtures(now);
  const make = (list: Fixture[]): Slip | undefined => {
    const games: SlipGame[] = list.map((f) => ({ id: f.id, options: f.options }));
    return 'games' in want ? slipOfGames(games, want.games) : slipForOdds(games, want.odds);
  };
  // Games in the next three days if they are enough, since people want a slip that finishes soon.
  const soon = fixtures.filter((f) => Date.parse(f.kickoff) < now.getTime() + 3 * DAY);
  const slip = make(soon) ?? make(fixtures);
  if (!slip) return null;
  const legs = slip.legs
    .map(({ gameId, ...pick }) => {
      const f = fixtures.find((x) => x.id === gameId)!;
      return { fixtureId: f.id, homeTeam: f.homeTeam, awayTeam: f.awayTeam, league: f.league, kickoff: f.kickoff, ...pick };
    })
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  return { legs, odds: slip.odds, chance: slip.chance };
}

/** What tipsters' public slips say about a game. Popular isn't the same as likely; the app says so. */
async function tipsterView(f: Fixture, now: Date) {
  const sb = getSupabase();
  const open = async (table: 'spotted_slips' | 'picks') => {
    const q = sb.from(table).select('legs').eq('result', 'pending').gt('first_kickoff', now.toISOString());
    return unwrap(await (table === 'picks' ? q.eq('visibility', 'public') : q).order('created_at', { ascending: false }).limit(500), table) ?? [];
  };
  const day = lagosDate(new Date(f.kickoff));
  const picked = new Map<string, { label: string; count: number }>();
  let slips = 0;
  for (const row of [...(await open('spotted_slips')), ...(await open('picks'))]) {
    const legs = parseLegs(row.legs).filter(
      (l) => teamsMatch(l.homeTeam, f.homeTeam) && teamsMatch(l.awayTeam, f.awayTeam) && lagosDate(l.kickoff) === day,
    );
    if (legs.length) slips++;
    for (const l of legs) {
      const key = outcomeKey(l.market, l.selection);
      const ours = f.options.find((o) => outcomeKey(o.market, o.selection) === key);
      const entry = picked.get(key) ?? { label: ours?.label ?? `${l.market}: ${l.selection}`, count: 0 };
      picked.set(key, { ...entry, count: entry.count + 1 });
    }
  }
  return { slips, top: [...picked.values()].sort((a, b) => b.count - a.count).slice(0, 3) };
}

export async function matchDetail(id: string, now = new Date()) {
  const f = await fixtureById(id);
  return {
    ...f,
    facts: [...formFacts(f.homeTeam, f.form.home ?? []), ...formFacts(f.awayTeam, f.form.away ?? [])],
    tipsters: await tipsterView(f, now),
  };
}
