import { z } from 'zod';
import { fixtureKey, splitMatch } from '../fixtureKey.js';
import type { Bookie, Leg, Slip } from '../types.js';
import { CodeNotFoundError, ResolverUnavailableError, SlipUnreadableError, type CodeResolver, type FetchLike } from './types.js';

/**
 * Booking-code lookup for every major Nigerian bookie through Manage Bet Codes
 * (https://managebetcodes.app/docs): GET /v1/view?code=…&bookmaker=…  →  normalised slip JSON.
 *
 * A successful view costs 1 credit (≈₦1); a failed view costs nothing, so trying a code against
 * several bookies is free when it misses. Every code is cached, so each costs at most 1 credit.
 *
 * Their documented example gives `match` as "A vs B" and `start_time` as "06:00 PM 21/10" (no year,
 * no timezone). We assume Lagos time (MBC_TIME_OFFSET_MINUTES, default 60) and infer the year. Run
 * `npm run bookie:probe -- <bookie> <CODE>` once with a real key to save a live response and confirm.
 */

export const DEFAULT_MBC_BASE_URL = 'https://api.managebetcodes.app/v1';

/** Our bookie names → their keys. */
export const MBC_KEYS: Record<Bookie, string> = {
  sportybet: 'sportybet',
  bet9ja: 'bet9ja',
  betking: 'betking',
  msport: 'msport',
  betway: 'betway',
  '1xbet': 'onexbet',
  '22bet': '22bet',
};

const Selection = z
  .object({
    match: z.string().optional(),
    home: z.string().optional(),
    away: z.string().optional(),
    home_team: z.string().optional(),
    away_team: z.string().optional(),
    league: z.string().optional().nullable(),
    tournament: z.string().optional().nullable(),
    section: z.string().optional().nullable(),
    sport: z.string().optional().nullable(),
    market: z.string(),
    selection: z.string(),
    odds: z.union([z.number(), z.string()]),
    status: z.string().optional().nullable(),
    start_time: z.union([z.string(), z.number()]).optional().nullable(),
    event_id: z.union([z.string(), z.number()]).optional().nullable(),
  })
  .passthrough();

const ViewResponse = z
  .object({
    code: z.string().optional(),
    status: z.string().optional(),
    selections: z.array(Selection),
    total_odds: z.union([z.number(), z.string()]).optional().nullable(),
  })
  .passthrough();

const ErrorEnvelope = z.object({ error: z.object({ code: z.string(), message: z.string().optional() }) });

/**
 * Parses their start_time. Accepts ISO strings, epoch seconds/ms, and the documented "hh:mm AM DD/MM".
 * For the year-less form, picks the year that puts the date closest to `now`.
 */
export function parseStartTime(raw: string | number | null | undefined, now: Date, offsetMinutes = 60): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return new Date(raw < 1e12 ? raw * 1000 : raw);
  const iso = Date.parse(raw);
  if (/\d{4}-\d{2}-\d{2}/.test(raw) && !Number.isNaN(iso)) return new Date(iso);

  const m = raw.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const ampm = m[3]?.toUpperCase();
  if (ampm === 'PM' && hour < 12) hour += 12;
  if (ampm === 'AM' && hour === 12) hour = 0;
  const day = Number(m[4]);
  const month = Number(m[5]) - 1;
  const build = (year: number) => new Date(Date.UTC(year, month, day, hour, minute) - offsetMinutes * 60_000);

  if (m[6]) {
    const y = Number(m[6]);
    return build(y < 100 ? 2000 + y : y);
  }
  const y = now.getUTCFullYear();
  const candidates = [build(y - 1), build(y), build(y + 1)];
  return candidates.reduce((best, d) =>
    Math.abs(d.getTime() - now.getTime()) < Math.abs(best.getTime() - now.getTime()) ? d : best,
  );
}

export function parseMbcView(bookie: Bookie, code: string, body: unknown, now = new Date(), offsetMinutes = 60): Slip {
  const parsed = ViewResponse.safeParse(body);
  if (!parsed.success) {
    throw new SlipUnreadableError(bookie, `unexpected Manage Bet Codes response: ${parsed.error.issues[0]?.message}`);
  }
  const legs: Leg[] = [];
  for (const s of parsed.data.selections) {
    const teams =
      s.home && s.away
        ? { homeTeam: s.home, awayTeam: s.away }
        : s.home_team && s.away_team
          ? { homeTeam: s.home_team, awayTeam: s.away_team }
          : s.match
            ? splitMatch(s.match)
            : null;
    const kickoff = parseStartTime(s.start_time ?? null, now, offsetMinutes);
    const odds = Number(s.odds);
    // Skip legs we can't place on a fixture or price; a slip with unusable legs isn't trackable.
    if (!teams || !kickoff || !Number.isFinite(odds) || odds <= 1) {
      throw new SlipUnreadableError(bookie, `unusable selection in ${code}: ${JSON.stringify(s).slice(0, 160)}`);
    }
    legs.push({
      eventId: fixtureKey(teams.homeTeam, teams.awayTeam, kickoff),
      homeTeam: teams.homeTeam,
      awayTeam: teams.awayTeam,
      league: s.league ?? s.tournament ?? s.section ?? undefined,
      market: s.market,
      selection: s.selection,
      odds,
      kickoff,
    });
  }
  if (legs.length === 0) throw new CodeNotFoundError(bookie, code);
  return { bookie, code, legs };
}

/** Keeps us under the per-key request rate across all bookies (60/min on the Developer plan). */
function throttle(minIntervalMs: number, now = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  let chain: Promise<unknown> = Promise.resolve();
  let last = 0;
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const job = chain.then(async () => {
      const wait = last + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      last = now();
      return fn();
    });
    chain = job.catch(() => undefined);
    return job;
  };
}

export interface MbcOptions {
  apiKey: string;
  fetchFn: FetchLike;
  baseUrl?: string;
  offsetMinutes?: number;
  minIntervalMs?: number;
  now?: () => Date;
}

/** One resolver per bookie, all sharing a single API key and throttle. */
export function manageBetCodesResolvers(bookies: readonly Bookie[], opts: MbcOptions): CodeResolver[] {
  const base = (opts.baseUrl ?? DEFAULT_MBC_BASE_URL).replace(/\/$/, '');
  const run = throttle(opts.minIntervalMs ?? 1100);
  const now = opts.now ?? (() => new Date());

  return bookies.map((bookie) => ({
    bookie,
    source: 'managebetcodes',
    async resolve(code: string): Promise<Slip> {
      const url = `${base}/view?code=${encodeURIComponent(code)}&bookmaker=${encodeURIComponent(MBC_KEYS[bookie])}`;
      const res = await run(() => opts.fetchFn(url, { headers: { 'X-API-Key': opts.apiKey, accept: 'application/json' } }));
      const body = await res.json().catch(() => null);
      if (res.ok) return parseMbcView(bookie, code, body, now(), opts.offsetMinutes);

      const err = ErrorEnvelope.safeParse(body);
      const errCode = err.success ? err.data.error.code : `HTTP ${res.status}`;
      if (errCode === 'slip_not_found' || errCode === 'invalid_code' || res.status === 404) {
        throw new CodeNotFoundError(bookie, code);
      }
      const hint =
        errCode === 'invalid_key'
          ? 'MBC_API_KEY is missing or wrong'
          : errCode === 'api_quota_exhausted' || errCode === 'plan_quota_exhausted'
            ? 'out of Manage Bet Codes credits'
            : errCode;
      throw new ResolverUnavailableError(bookie, `Manage Bet Codes: ${hint}`);
    },
  }));
}
