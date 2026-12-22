/**
 * A bookie-independent id for a fixture: normalised team names + match date (Lagos time).
 *
 * Bookies use different event ids and spell teams differently ("Man Utd", "Manchester United FC").
 * Keying legs by fixture lets the same slip posted as a SportyBet code in one channel and a Bet9ja
 * code in another merge into one Spotted card, and lets settlement match any bookie's leg to a result.
 */

const ALIASES: Record<string, string> = {
  // English / European clubs
  'man utd': 'manchester united',
  'man united': 'manchester united',
  'man u': 'manchester united',
  'man city': 'manchester city',
  'man c': 'manchester city',
  spurs: 'tottenham hotspur',
  tottenham: 'tottenham hotspur',
  gunners: 'arsenal',
  blues: 'chelsea',
  reds: 'liverpool',
  wolves: 'wolverhampton wanderers',
  wolverhampton: 'wolverhampton wanderers',
  'nottm forest': 'nottingham forest',
  "nott'm forest": 'nottingham forest',
  'newcastle utd': 'newcastle united',
  newcastle: 'newcastle united',
  'west ham': 'west ham united',
  'brighton & hove albion': 'brighton',
  'brighton and hove albion': 'brighton',
  'leeds utd': 'leeds united',
  leeds: 'leeds united',
  'sheffield utd': 'sheffield united',
  psg: 'paris saint germain',
  'paris sg': 'paris saint germain',
  'paris saint-germain': 'paris saint germain',
  inter: 'inter milan',
  internazionale: 'inter milan',
  'fc internazionale milano': 'inter milan',
  'ac milan': 'milan',
  'atletico madrid': 'atletico de madrid',
  'atl madrid': 'atletico de madrid',
  'atl. madrid': 'atletico de madrid',
  'bayern munich': 'bayern munchen',
  'bayern münchen': 'bayern munchen',
  'borussia dortmund': 'dortmund',
  bvb: 'dortmund',
  // Nigerian NPFL clubs
  'enyimba of aba': 'enyimba',
  'enyimba international': 'enyimba',
  'rivers utd': 'rivers united',
  'plateau utd': 'plateau united',
  'kano pillars': 'kano pillars',
  'remo stars': 'remo stars',
  'sunshine stars': 'sunshine stars',
  'heartland owerri': 'heartland',
  'rangers int': 'enugu rangers',
  'rangers international': 'enugu rangers',
};

const NOISE = /\b(fc|cf|afc|sc|ac|cd|ud|sd|sk|fk|bk|if|club|calcio|de futbol)\b/g;

export function normTeam(name: string): string {
  let s = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9&' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const direct = ALIASES[s];
  if (direct) return direct;
  s = s.replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
  return ALIASES[s] ?? s;
}

/** Match date in Lagos time (UTC+1, no DST), so late kickoffs don't drift to the next UTC day. */
export function lagosDate(d: Date): string {
  return new Date(d.getTime() + 3600_000).toISOString().slice(0, 10);
}

export function fixtureKey(home: string, away: string, kickoff: Date): string {
  return `fx:${normTeam(home)}|${normTeam(away)}|${lagosDate(kickoff)}`;
}

/** Splits "Arsenal vs Brighton" / "Arsenal - Brighton" / "Arsenal v Brighton" into teams. */
export function splitMatch(match: string): { homeTeam: string; awayTeam: string } | null {
  const parts = match.split(/\s+(?:vs\.?|v|-|–|—)\s+/i);
  if (parts.length !== 2 || !parts[0]?.trim() || !parts[1]?.trim()) return null;
  return { homeTeam: parts[0].trim(), awayTeam: parts[1].trim() };
}
