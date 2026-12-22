import { normTeam } from './fixtureKey.js';

/**
 * Team-name matching across bookies and results providers.
 * Delegates normalization to `fixtureKey.ts` so there is one canonical alias table.
 */

export function normalizeTeamName(name: string): string {
  return normTeam(name);
}

export function teamsMatch(a: string, b: string): boolean {
  return normTeam(a) === normTeam(b);
}

const TEN_MIN_MS = 10 * 60_000;

/** Same fixture across bookies: both teams match (home/away) and kickoffs within ±10 min. */
export function sameFixture(
  a: { homeTeam: string; awayTeam: string; kickoff: Date },
  b: { homeTeam: string; awayTeam: string; kickoff: Date },
): boolean {
  if (!teamsMatch(a.homeTeam, b.homeTeam) || !teamsMatch(a.awayTeam, b.awayTeam)) return false;
  return Math.abs(a.kickoff.getTime() - b.kickoff.getTime()) <= TEN_MIN_MS;
}
