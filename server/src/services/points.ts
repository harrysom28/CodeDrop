import type { Option } from '../core/forecast.js';
import { moneyPlay } from '../config.js';
import { settleOption } from '../core/houseMarkets.js';
import type { LegResult } from '../core/types.js';
import { HttpError } from '../errors.js';
import { fetchAll, getSupabase, isUuid, unwrap } from '../supabase.js';
import { balanceOf, userAccount } from './ledger.js';
import { fixtureById, mapFixture, type Fixture } from './matches.js';
import { enqueueNotification } from './notifications.js';
import { rethrowStakeLimit } from './playLimits.js';
import { VOID_AFTER_MS } from './results/apiFootball.js';

/**
 * Bets against the house and challenges between members, in one of two currencies. The server runs one at a time.
 *
 * Points are play money. They can't be cashed out, sent to someone or swapped for a prize, and must stay
 * that way without a betting licence. Naira comes from the wallet, one naira to the point, and is only used
 * when MONEY_PLAY_ENABLED is on. A bet is always settled in the currency it was placed in, and points never
 * become naira.
 */

export type Currency = 'points' | 'naira';
export const currency = (): Currency => (moneyPlay() ? 'naira' : 'points');
const inWords = (n: number, c: Currency) => (c === 'naira' ? `₦${n.toLocaleString('en-NG')}` : `${n} points`);

export const MIN_STAKE = 10;
export const MAX_STAKE = 5_000;
export const MAX_PAYOUT = 250_000;

const REFUSALS: Record<string, [number, string, string]> = {
  P0002: [409, "You don't have enough in your wallet for that", 'not_enough_money'],
  P0010: [409, "You don't have enough points for that", 'not_enough_points'],
  P0011: [409, 'That game has already started', 'game_started'],
  P0012: [409, 'Someone else took this challenge, or it was withdrawn', 'challenge_taken'],
  P0015: [409, "This person isn't taking challenges", 'not_available'],
  P0016: [409, 'You already have three challenges waiting for them', 'too_many_challenges'],
  P0017: [403, 'This challenge is for someone else', 'not_invited'],
  P0013: [400, "You can't accept your own challenge", 'own_challenge'],
};

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(fn, args);
  const refused = error?.code ? REFUSALS[error.code] : undefined;
  if (refused) throw new HttpError(...refused);
  rethrowStakeLimit(error);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

export async function pointsStatus(userId: string) {
  if (moneyPlay()) {
    // Nothing is given away: free points would have to be paid out in cash.
    return { currency: currency(), balance: Math.floor(await balanceOf(userAccount(userId))), dailyReady: false };
  }
  const [s] = await call<Array<{ balance: number; daily_ready: boolean }>>('points_status', { p_user_id: userId });
  return { currency: currency(), balance: s!.balance, dailyReady: s!.daily_ready };
}

export async function claimDaily(userId: string) {
  if (moneyPlay()) throw new HttpError(409, 'There are no free points while you play in naira', 'money_on');
  await call('points_daily', { p_user_id: userId });
  return pointsStatus(userId);
}

export interface WantedPick {
  fixtureId: string;
  market: string;
  selection: string;
}

function optionOf(f: Fixture, want: { market: string; selection: string }): Option {
  if (f.status !== 'scheduled' || Date.parse(f.kickoff) <= Date.now()) throw new HttpError(...REFUSALS.P0011!);
  const option = f.options.find((o) => o.market === want.market && o.selection === want.selection);
  if (!option) throw new HttpError(409, 'That pick is no longer offered', 'odds_changed');
  return option;
}

// ── House bets ───────────────────────────────────────────────────────────────

interface WagerLeg extends Option {
  fixtureId: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  kickoff: string;
  result: LegResult;
}

/** Whole units, rounded down, with the same allowance as roundOdds: 100 at 2.30 pays 230, not 229. */
const payoutOf = (stake: number, legs: Array<{ odds: number }>) =>
  Math.min(MAX_PAYOUT, Math.floor(stake * legs.reduce((a, l) => a * l.odds, 1) + 1e-6));

/** Prices come from our own record of the game, never the phone. `odds` is only what the person was shown. */
export async function placeWager(userId: string, input: { legs: WantedPick[]; stake: number; odds: number }) {
  const ids = input.legs.map((l) => l.fixtureId);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Pick each game once');
  if (!ids.every(isUuid)) throw new HttpError(404, 'Match not found');
  const rows = unwrap(await getSupabase().from('fixtures').select('*').in('id', ids), 'wager fixtures') ?? [];
  const legs: WagerLeg[] = input.legs.map((want) => {
    const row = rows.find((r) => r.id === want.fixtureId);
    if (!row) throw new HttpError(404, 'Match not found');
    const f = mapFixture(row);
    return {
      ...optionOf(f, want),
      fixtureId: f.id,
      homeTeam: f.homeTeam,
      awayTeam: f.awayTeam,
      league: f.league,
      kickoff: f.kickoff,
      result: 'pending',
    };
  });
  const odds = Math.round(legs.reduce((a, l) => a * l.odds, 1) * 100) / 100;
  if (odds < input.odds - 0.005) throw new HttpError(409, `The odds are now ${odds.toFixed(2)}. Check and place it again.`, 'odds_changed');
  const id = await call<string>('place_wager', { p_user_id: userId, p_legs: legs, p_stake: input.stake, p_odds: odds, p_currency: currency() });
  return { id, odds, stake: input.stake, toReturn: payoutOf(input.stake, legs) };
}

// ── Challenges ───────────────────────────────────────────────────────────────

/** Stakes that make both sides fair: the likelier side puts in more. */
export function opponentStake(stake: number, chance: number): number {
  return Math.max(1, Math.round((stake * (1 - chance)) / chance));
}

/** Anyone can take it, unless `invitedId` names the one person who can. */
export async function createChallenge(userId: string, input: WantedPick & { stake: number; invitedId?: string }) {
  const f = await fixtureById(input.fixtureId);
  const option = optionOf(f, input);
  const theirs = opponentStake(input.stake, option.chance);
  if (input.invitedId === userId) throw new HttpError(400, "You can't challenge yourself");
  const name = input.invitedId ? await handleOf(userId) : null;
  if (input.invitedId && !name) throw new HttpError(409, 'Choose a name before you challenge someone', 'name_required');
  if (theirs > MAX_STAKE) throw new HttpError(400, `They would have to put in ${inWords(theirs, currency())}. Try a smaller amount.`);
  const id = await call<string>('create_challenge', {
    p_user_id: userId,
    p_fixture_id: f.id,
    p_market: option.market,
    p_selection: option.selection,
    p_label: option.label,
    p_stake: input.stake,
    p_opponent_stake: theirs,
    p_invited_id: input.invitedId ?? null,
    p_currency: currency(),
  });
  if (input.invitedId) {
    await enqueueNotification({
      userId: input.invitedId,
      type: 'challenge',
      title: `@${name} challenged you`,
      body: `They say ${option.label} in ${f.homeTeam} vs ${f.awayTeam}. Think they're wrong?`,
      data: { challengeId: id },
      invitesBetting: true,
    }).catch(() => undefined);
  }
  return { id, stake: input.stake, opponentStake: theirs };
}

async function handleOf(userId: string): Promise<string | null> {
  const row = unwrap(await getSupabase().from('users').select('handle').eq('id', userId).maybeSingle(), 'handle');
  return (row?.handle as string | null) ?? null;
}

export async function acceptChallenge(userId: string, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Challenge not found');
  const creator = await call<string>('accept_challenge', { p_id: id, p_user_id: userId, p_currency: currency() });
  await enqueueNotification({
    userId: creator,
    type: 'challenge',
    title: 'Challenge accepted',
    body: 'Someone took your challenge. It settles after the game.',
    data: { challengeId: id },
  }).catch(() => undefined);
}

/** The creator takes it back, or the invited person says no. */
export async function cancelChallenge(userId: string, id: string) {
  if (!isUuid(id) || !(await call<boolean>('cancel_challenge', { p_id: id, p_user_id: userId }))) {
    throw new HttpError(409, 'Someone has already accepted this challenge', 'challenge_taken');
  }
  const c = await challengeById(id, userId);
  if (c.forMe) {
    await enqueueNotification({
      userId: c.creatorId,
      type: 'challenge',
      title: 'Challenge declined',
      body: `${c.invited} passed on your challenge. Your stake is back.`,
      data: { challengeId: id },
    }).catch(() => undefined);
  }
}

const CHALLENGE_COLUMNS =
  '*, fixtures(home_team, away_team, league, kickoff), users!challenges_creator_id_fkey(handle, display_name), opponent:users!challenges_opponent_id_fkey(handle, display_name), invited:users!challenges_invited_id_fkey(handle, display_name)';

type Person = { handle: string | null; display_name: string | null } | null;
const nameOf = (p: Person) => p?.handle ?? p?.display_name ?? 'Member';

function mapChallenge(r: Record<string, unknown>, viewer?: string) {
  const f = r.fixtures as { home_team: string; away_team: string; league: string; kickoff: string };
  const mine = Boolean(viewer) && r.creator_id === viewer;
  const taken = Boolean(viewer) && r.opponent_id === viewer;
  const status = String(r.status);
  return {
    id: String(r.id),
    fixtureId: String(r.fixture_id),
    homeTeam: f.home_team,
    awayTeam: f.away_team,
    league: f.league,
    kickoff: f.kickoff,
    label: String(r.label),
    creator: nameOf(r.users as Person),
    /** The one person who can take it, or null when anyone can. */
    invited: r.invited_id ? nameOf(r.invited as Person) : null,
    forMe: Boolean(viewer) && r.invited_id === viewer,
    opponent: r.opponent_id ? nameOf(r.opponent as Person) : null,
    currency: r.currency as Currency,
    creatorStake: Number(r.creator_stake),
    opponentStake: Number(r.opponent_stake),
    mine,
    /** The viewer is the one who accepted. */
    taken,
    status,
    /** From the viewer's side, so nothing for someone only looking. */
    result: (mine || taken) && (status === 'won' || status === 'lost') ? ((status === 'won') === mine ? 'won' : 'lost') : null,
    createdAt: String(r.created_at),
  };
}

/** Challenges this person can take, those meant for them first, and their own. Only on games that haven't started. */
export async function openChallenges(viewer?: string, fixtureId?: string) {
  if (fixtureId !== undefined && !isUuid(fixtureId)) throw new HttpError(404, 'Match not found');
  let q = getSupabase().from('challenges').select(CHALLENGE_COLUMNS).eq('status', 'open').eq('currency', currency());
  if (fixtureId) q = q.eq('fixture_id', fixtureId);
  q = viewer ? q.or(`invited_id.is.null,invited_id.eq.${viewer},creator_id.eq.${viewer}`) : q.is('invited_id', null);
  const rows = unwrap(await q.order('created_at', { ascending: false }).limit(100), 'open challenges') ?? [];
  return rows
    .map((r) => mapChallenge(r as Record<string, unknown>, viewer))
    .filter((c) => Date.parse(c.kickoff) > Date.now())
    .sort((a, b) => Number(b.forMe) - Number(a.forMe));
}

/** For chat cards. Only open-to-anyone challenges are ever posted. */
export async function challengesByIds(ids: string[], viewer?: string) {
  if (!ids.length) return [];
  const rows = unwrap(await getSupabase().from('challenges').select(CHALLENGE_COLUMNS).in('id', ids).is('invited_id', null), 'chat challenges') ?? [];
  return rows.map((r) => mapChallenge(r as Record<string, unknown>, viewer));
}

/** A challenge meant for one person is only ever seen by the two of them. */
export async function challengeById(id: string, viewer?: string) {
  const row = isUuid(id)
    ? unwrap(await getSupabase().from('challenges').select(CHALLENGE_COLUMNS).eq('id', id).maybeSingle(), 'challenge')
    : null;
  if (!row || (row.invited_id && ![row.creator_id, row.invited_id].includes(viewer))) throw new HttpError(404, 'Challenge not found');
  return { ...mapChallenge(row as Record<string, unknown>, viewer), creatorId: String(row.creator_id) };
}

export async function myPlays(userId: string) {
  const sb = getSupabase();
  const own = async (column: 'creator_id' | 'opponent_id') =>
    unwrap(await sb.from('challenges').select(CHALLENGE_COLUMNS).eq(column, userId).order('created_at', { ascending: false }).limit(50), 'my challenges') ?? [];
  const wagers =
    unwrap(await sb.from('wagers').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(50), 'my wagers') ?? [];
  return {
    wagers: wagers.map((w) => ({
      id: String(w.id),
      legs: w.legs as WagerLeg[],
      currency: w.currency as Currency,
      stake: Number(w.stake),
      odds: Number(w.odds),
      toReturn: payoutOf(Number(w.stake), w.legs as WagerLeg[]),
      result: String(w.result),
      payout: Number(w.payout),
      createdAt: String(w.created_at),
    })),
    challenges: [...(await own('creator_id')), ...(await own('opponent_id'))]
      .map((r) => mapChallenge(r as Record<string, unknown>, userId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

// ── Settling ─────────────────────────────────────────────────────────────────

function outcome(f: Fixture, market: string, selection: string, now: Date): LegResult {
  if (f.status === 'void') return 'void';
  if (f.status !== 'finished') return 'pending';
  const result = settleOption(market, selection, { home: f.homeGoals!, away: f.awayGoals!, halfTime: f.halfTime ?? undefined });
  // A half-time bet whose half-time score never arrived gets its stake back instead of waiting for ever.
  return result === 'pending' && now.getTime() - Date.parse(f.kickoff) > VOID_AFTER_MS ? 'void' : result;
}

/** Pays out everything whose games are decided. Each payout can only happen once, so it is safe to repeat. */
export async function settlePointsPlays(now = new Date()) {
  const sb = getSupabase();
  const errors: string[] = [];
  let settled = 0;
  const attempt = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      errors.push(`${what}: ${(err as Error).message}`);
    }
  };
  const tell = (userId: string, title: string, body: string) =>
    enqueueNotification({ userId, type: 'bet_settled', title, body }).catch(() => undefined);

  await attempt('challenges', async () => {
    const rows = await fetchAll(
      (from, to) => sb.from('challenges').select('*').in('status', ['open', 'accepted']).order('created_at').order('id').range(from, to),
      'challenges load',
    );
    const games = await fixturesFor(rows.map((r) => String(r.fixture_id)));
    for (const c of rows) {
      await attempt(`challenge ${c.id}`, async () => {
        const f = games.get(String(c.fixture_id))!;
        if (c.status === 'open') {
          if (f.status !== 'scheduled' || Date.parse(f.kickoff) <= now.getTime()) await call('cancel_challenge', { p_id: c.id });
          return;
        }
        const result = outcome(f, String(c.market), String(c.selection), now);
        if (result === 'pending' || !(await call<boolean>('settle_challenge', { p_id: c.id, p_result: result }))) return;
        settled++;
        const pot = Number(c.creator_stake) + Number(c.opponent_stake);
        const message = (won: boolean) =>
          result === 'void' ? "This one didn't count. Your stake is back." : won ? `You won ${inWords(pot, c.currency as Currency)}.` : 'This one went the other way.';
        await tell(String(c.creator_id), `Challenge: ${f.homeTeam} vs ${f.awayTeam}`, message(result === 'won'));
        await tell(String(c.opponent_id), `Challenge: ${f.homeTeam} vs ${f.awayTeam}`, message(result === 'lost'));
      });
    }
  });

  await attempt('wagers', async () => {
    const rows = await fetchAll(
      (from, to) => sb.from('wagers').select('*').eq('result', 'pending').order('created_at').order('id').range(from, to),
      'wagers load',
    );
    const games = await fixturesFor(rows.flatMap((r) => (r.legs as WagerLeg[]).map((l) => l.fixtureId)));
    for (const w of rows) {
      await attempt(`wager ${w.id}`, async () => {
        const legs = (w.legs as WagerLeg[]).map((l) => ({ ...l, result: outcome(games.get(l.fixtureId)!, l.market, l.selection, now) }));
        const live = legs.filter((l) => l.result !== 'void');
        const result = live.some((l) => l.result === 'lost')
          ? 'lost'
          : live.some((l) => l.result === 'pending')
            ? 'pending'
            : live.length
              ? 'won'
              : 'void';
        if (result === 'pending') return;
        const stake = Number(w.stake);
        const payout = result === 'lost' ? 0 : payoutOf(stake, live);
        if (!(await call<boolean>('settle_wager', { p_id: w.id, p_legs: legs, p_result: result, p_payout: payout }))) return;
        settled++;
        await tell(
          String(w.user_id),
          `${w.currency === 'naira' ? 'Bet' : 'Points bet'} ${result === 'void' ? 'returned' : result}`,
          result === 'won'
            ? `It paid ${inWords(payout, w.currency as Currency)}.`
            : result === 'void'
              ? "It didn't count, so your stake is back."
              : `${inWords(stake, w.currency as Currency)} lost.`,
        );
      });
    }
  });
  return { settled, errors };
}

async function fixturesFor(ids: string[]): Promise<Map<string, Fixture>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, Fixture>();
  for (let i = 0; i < unique.length; i += 100) {
    const rows = unwrap(await getSupabase().from('fixtures').select('*').in('id', unique.slice(i, i + 100)), 'fixtures for settling') ?? [];
    for (const r of rows) out.set(String(r.id), mapFixture(r));
  }
  return out;
}

export async function pointsInsights(days: number) {
  return call<Record<string, unknown>>('points_insights', { p_days: days, p_currency: currency() });
}
