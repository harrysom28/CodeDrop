import { Router } from 'express';
import { z } from 'zod';
import { MAX_SLIP_LEGS } from '../core/forecast.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { agentRecord, buildSlip, fixturesByIds, listedOptions, matchDetail, upcomingFixtures } from '../services/matches.js';
import {
  acceptChallenge,
  cancelChallenge,
  challengeById,
  claimDaily,
  createChallenge,
  MAX_STAKE,
  MIN_STAKE,
  myPlays,
  openChallenges,
  placeWager,
  pointsInsights,
  pointsStatus,
} from '../services/points.js';
import { visibleMessage } from '../services/rooms.js';

const Pick = z.object({ fixtureId: z.string(), market: z.string().max(40), selection: z.string().max(40) });
const Stake = z.number().int().min(MIN_STAKE).max(MAX_STAKE);

/** Real matches with forecasts, and the points games played on them. */
export function matchesRouter() {
  const r = Router();

  r.get('/matches', async (_req, res) => {
    const [items, record] = await Promise.all([upcomingFixtures(), agentRecord()]);
    res.json({
      items: items.map(({ form: _form, odds, ...f }) => ({ ...f, options: listedOptions(f), bets: f.options.length, pricedByBookies: Boolean(odds) })),
      record,
    });
  });

  /** Today's prices for the games in someone's slip, with every bet type. */
  r.get('/matches/prices', async (req, res) => {
    const { ids } = z.object({ ids: z.string().max(400) }).parse(req.query);
    const items = await fixturesByIds(ids.split(',').slice(0, MAX_SLIP_LEGS));
    res.json({ items: items.map(({ form: _form, odds: _odds, ...f }) => f) });
  });

  r.get('/matches/slip', async (req, res) => {
    const q = z
      .object({
        games: z.coerce.number().int().min(2).max(MAX_SLIP_LEGS).optional(),
        odds: z.coerce.number().min(1.5).max(100).optional(),
      })
      .parse(req.query);
    res.json({ slip: await buildSlip(q.odds ? { odds: q.odds } : { games: q.games ?? 5 }) });
  });

  r.get('/matches/:id', async (req, res) => {
    const id = String(req.params.id);
    const match = await matchDetail(id);
    res.json({ ...match, challenges: await openChallenges(req.userId, id) });
  });

  r.get('/me/points', requireUser, async (req, res) => {
    res.json(await pointsStatus(req.userId!));
  });

  r.post('/me/points/daily', requireUser, async (req, res) => {
    res.json(await claimDaily(req.userId!));
  });

  r.get('/me/wagers', requireUser, async (req, res) => {
    res.json(await myPlays(req.userId!));
  });

  r.post('/me/wagers', requireUser, async (req, res) => {
    const body = z.object({ legs: z.array(Pick).min(1).max(MAX_SLIP_LEGS), stake: Stake, odds: z.number().min(1) }).parse(req.body);
    res.status(201).json(await placeWager(req.userId!, body));
  });

  r.get('/challenges', async (req, res) => {
    res.json({ items: await openChallenges(req.userId) });
  });

  r.get('/challenges/:id', async (req, res) => {
    const { creatorId: _creatorId, ...c } = await challengeById(String(req.params.id), req.userId);
    res.json(c);
  });

  r.post('/challenges', requireUser, async (req, res) => {
    // The person is named by one of their chat messages, so the app never handles other members' account ids.
    const { toMessageId, ...body } = Pick.extend({ stake: Stake, toMessageId: z.string().optional() }).parse(req.body);
    const invitedId = toMessageId === undefined ? undefined : (await visibleMessage(toMessageId)).user_id;
    res.status(201).json(await createChallenge(req.userId!, { ...body, invitedId }));
  });

  r.post('/challenges/:id/accept', requireUser, async (req, res) => {
    const id = String(req.params.id);
    await acceptChallenge(req.userId!, id);
    const { creatorId: _creatorId, ...c } = await challengeById(id, req.userId);
    res.json(c);
  });

  r.post('/challenges/:id/cancel', requireUser, async (req, res) => {
    await cancelChallenge(req.userId!, String(req.params.id));
    res.json({ ok: true });
  });

  /** Who plays, how often and on what: the numbers a bookmaker partner would ask for. */
  r.get('/admin/points', requireUser, requireAdmin, async (req, res) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    res.json(await pointsInsights(days));
  });

  return r;
}
