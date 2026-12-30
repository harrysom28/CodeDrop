import type { Match } from './matches';

/** The local calendar day of a kickoff, which sorts and compares as text. */
export function dayOf(iso: string): string {
  const d = new Date(iso);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** Two countries can each have a "Premier League", so the name alone isn't enough. */
export const leagueOf = (m: Pick<Match, 'league' | 'country'>) => `${m.country ?? ''}|${m.league}`;

export interface MatchFilter {
  /** Null for every day. */
  day: string | null;
  /** Empty for every league. */
  leagues: string[];
}

export const filterMatches = (matches: Match[], f: MatchFilter) =>
  matches.filter((m) => (!f.day || dayOf(m.kickoff) === f.day) && (!f.leagues.length || f.leagues.includes(leagueOf(m))));

export interface MatchSection {
  key: string;
  league: string;
  country: string | null;
  kickoff: string;
  data: Match[];
}

/** One section per league per day, in the order their first games kick off. */
export function matchSections(matches: Match[]): MatchSection[] {
  const byKey = new Map<string, MatchSection>();
  for (const m of [...matches].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))) {
    const key = `${dayOf(m.kickoff)}|${leagueOf(m)}`;
    const section = byKey.get(key);
    if (section) section.data.push(m);
    else byKey.set(key, { key, league: m.league, country: m.country, kickoff: m.kickoff, data: [m] });
  }
  // A game after midnight can't come between two leagues of the day before: the day is compared first.
  return [...byKey.values()].sort((a, b) => dayOf(a.kickoff).localeCompare(dayOf(b.kickoff)));
}

export interface LeagueChoice {
  id: string;
  league: string;
  country: string | null;
  count: number;
}

/** Every league with games, by country then name. */
export function leagueChoices(matches: Match[]): LeagueChoice[] {
  const all = new Map<string, LeagueChoice>();
  for (const m of matches) {
    const id = leagueOf(m);
    const known = all.get(id);
    if (known) known.count++;
    else all.set(id, { id, league: m.league, country: m.country, count: 1 });
  }
  return [...all.values()].sort((a, b) => (a.country ?? '').localeCompare(b.country ?? '') || a.league.localeCompare(b.league));
}
