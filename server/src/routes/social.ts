import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { rankTipsters, scoreTipster, type SettledPickStat } from '../core/ranking.js';
import { HttpError } from '../errors.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { channelRecordFor, startChannelClaim } from '../services/claim.js';
import { annotate, consistentFeed, rankFeed } from '../core/quality.js';
import { pickCandidates, recentWinners, spottedCandidates } from '../services/feed.js';
import { presentUser, type DbUserRow } from '../services/users.js';
import { getSupabase, isUuid, unwrap } from '../supabase.js';

function uuidParam(v: unknown, what: string): string {
  if (!isUuid(v)) throw new HttpError(404, `${what} not found`);
  return v;
}

function usernameParam(v: unknown): string {
  if (typeof v !== 'string' || !/^@?[A-Za-z0-9_]{4,32}$/.test(v)) throw new HttpError(400, 'Invalid channel username');
  return v.replace(/^@/, '').toLowerCase();
}

async function tipsterStatsFromDb(opts: { sinceIso?: string; tipsterId?: string; verifiedOnly?: boolean }) {
  let query = getSupabase()
    .from('picks')
    .select('tipster_id, stake_units, profit_units, clv')
    .in('result', ['won', 'lost', 'void'])
    .order('settled_at', { ascending: true });
  if (opts.sinceIso) query = query.gte('settled_at', opts.sinceIso);
  if (opts.tipsterId) query = query.eq('tipster_id', opts.tipsterId);
  if (opts.verifiedOnly) query = query.eq('source_verified', true);

  const rows = unwrap(await query, 'tipsterStatsFromDb') ?? [];
  const grouped = new Map<string, SettledPickStat[]>();
  for (const r of rows) {
    const id = String(r.tipster_id);
    const list = grouped.get(id) ?? [];
    list.push({
      stakeUnits: Number(r.stake_units),
      profitUnits: Number(r.profit_units ?? 0),
      clv: r.clv != null ? Number(r.clv) : undefined,
    });
    grouped.set(id, list);
  }
  return [...grouped.entries()].map(([id, picks]) => scoreTipster(id, picks));
}

export function socialRouter() {
  const r = Router();

  r.get('/feed', async (req, res) => {
    const tab = z.enum(['all', 'consistent', 'following', 'trending', 'spotted']).default('all').parse(req.query.tab);
    const now = new Date();
    const viewer = { userId: req.userId };

    if (tab === 'spotted') {
      return res.json({ tab, items: rankFeed(await spottedCandidates(now), now) });
    }

    if (tab === 'following') {
      if (!req.userId) throw new HttpError(401, 'Sign in to see who you follow');
      const follows = unwrap(
        await getSupabase().from('follows').select('tipster_id').eq('follower_id', req.userId),
        'follows list',
      );
      const picks = await pickCandidates(
        { tipsterIds: (follows ?? []).map((f) => String(f.tipster_id)), now },
        viewer,
      );
      return res.json({ tab, items: rankFeed(picks, now) });
    }

    const [picks, spotted] = await Promise.all([
      pickCandidates({ now }, viewer),
      spottedCandidates(now),
    ]);

    if (tab === 'consistent') {
      const out = consistentFeed([...picks, ...spotted], now);
      return res.json({ tab, ...out });
    }

    if (tab === 'trending') {
      const heat = (c: (typeof picks)[number]) =>
        c.kind === 'pick' ? Number(c.item.copyCount ?? 0) * 3 : Number(c.item.alsoPostedBy ?? 0);
      const ranked = [...picks, ...spotted].sort((a, b) => heat(b) - heat(a)).slice(0, 50);
      return res.json({ tab, items: ranked.map((c) => annotate(c, now)) });
    }

    res.json({ tab, items: rankFeed([...picks, ...spotted], now) });
  });

  r.get('/feed/winners', async (req, res) => {
    const hours = z.coerce.number().int().min(6).max(168).default(36).parse(req.query.hours);
    res.json(await recentWinners(new Date(), hours));
  });

  r.post('/follows/:tipsterId', requireUser, async (req, res) => {
    const tipsterId = uuidParam(req.params.tipsterId, 'Tipster');
    if (tipsterId === req.userId!) throw new HttpError(400, "You can't follow yourself");
    unwrap(
      await getSupabase()
        .from('follows')
        .upsert({ follower_id: req.userId!, tipster_id: tipsterId, alerts: true }, { onConflict: 'follower_id,tipster_id', ignoreDuplicates: true }),
      'follows add',
    );
    res.status(204).end();
  });

  r.delete('/follows/:tipsterId', requireUser, async (req, res) => {
    const tipsterId = uuidParam(req.params.tipsterId, 'Tipster');
    unwrap(
      await getSupabase().from('follows').delete().eq('follower_id', req.userId!).eq('tipster_id', tipsterId),
      'follows remove',
    );
    res.status(204).end();
  });

  r.get('/leaderboard', async (req, res) => {
    const days = z.coerce.number().int().min(7).max(365).optional().parse(req.query.days);
    const sinceIso = days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
    const verified = unwrap(
      await getSupabase().from('users').select('id, handle, display_name').eq('id_verified', true),
      'leaderboard verified users',
    );
    const byId = new Map(
      (verified ?? []).map((u) => [String(u.id), { _id: u.id, id: u.id, handle: u.handle, displayName: u.display_name }]),
    );
    // Only source-verified (bookie-resolved) picks count toward official rankings.
    const scores = (await tipsterStatsFromDb({ sinceIso, verifiedOnly: true })).filter((s) => byId.has(s.tipsterId));
    const ranked = rankTipsters(scores).map((s) => ({ ...s, tipster: byId.get(s.tipsterId) }));
    res.json({ items: ranked });
  });

  r.get('/tipsters/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Tipster');
    const sb = getSupabase();
    const user = unwrap(await sb.from('users').select('*').eq('id', id).maybeSingle(), 'tipsters get');
    if (!user) throw new HttpError(404, 'Tipster not found');
    const [[score], followersRes, followCheck] = await Promise.all([
      tipsterStatsFromDb({ tipsterId: id, verifiedOnly: true }),
      sb.from('follows').select('follower_id', { count: 'exact', head: true }).eq('tipster_id', id),
      req.userId
        ? sb.from('follows').select('follower_id').eq('follower_id', req.userId).eq('tipster_id', id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const safeUser = presentUser(user as DbUserRow);
    const { phone: _phone, email: _email, ...publicTipster } = safeUser;
    void _phone;
    void _email;
    res.json({
      tipster: publicTipster,
      score: score ?? null,
      followers: followersRes.count ?? 0,
      isFollowing: Boolean(followCheck.data),
    });
  });

  r.post('/admin/channels', requireAdmin, async (req, res) => {
    const body = z.object({ usernames: z.array(z.string().regex(/^@?[A-Za-z0-9_]{4,32}$/)).min(1).max(200) }).parse(req.body);
    const rows = body.usernames.map((u) => ({
      source: 'telegram',
      username: u.replace(/^@/, '').toLowerCase(),
      enabled: true,
    }));
    const { data, error } = await getSupabase()
      .from('channels')
      .upsert(rows, { onConflict: 'source,username', ignoreDuplicates: true })
      .select('id');
    if (error) throw new Error(`admin channels upsert: ${error.message}`);
    res.json({ added: data?.length ?? 0 });
  });

  r.get('/channels/:username/record', requireAdmin, async (req, res) => {
    res.json(await channelRecordFor(usernameParam(req.params.username)));
  });

  r.post('/channels/:username/claim/start', requireUser, async (req, res) => {
    const out = await startChannelClaim(usernameParam(req.params.username), req.userId!);
    res.json(out);
  });

  r.get('/me/channel-record', requireUser, async (req, res) => {
    const channel = unwrap(
      await getSupabase()
        .from('channels')
        .select('username')
        .eq('claimed_by', req.userId!)
        .eq('source', 'telegram')
        .maybeSingle(),
      'me channel record lookup',
    );
    if (!channel) throw new HttpError(404, 'No claimed channel');
    res.json(await channelRecordFor(String(channel.username)));
  });

  r.post('/channels/:username/opt-out', requireUser, async (req, res) => {
    const username = usernameParam(req.params.username);
    const sb = getSupabase();
    const channel = unwrap(
      await sb.from('channels').select('*').eq('source', 'telegram').eq('username', username).maybeSingle(),
      'opt-out lookup',
    );
    const isAdmin = config.ADMIN_USER_IDS.includes(req.userId!);
    const isOwner = channel?.claimed_by === req.userId || channel?.claim_requested_by === req.userId;
    if (!isAdmin && !isOwner) throw new HttpError(403, 'Only the claimant or an admin can opt out');

    unwrap(
      await sb
        .from('channels')
        .upsert({ source: 'telegram', username, opted_out: true, enabled: false }, { onConflict: 'source,username' }),
      'opt-out channel',
    );
    const handle = `@${username}`;
    const { data: affected } = await sb.from('spotted_sightings').select('spotted_slip_id').eq('channel', handle);
    await sb.from('spotted_sightings').delete().eq('channel', handle);
    const slipIds = [...new Set((affected ?? []).map((a) => String(a.spotted_slip_id)))];
    for (const sid of slipIds) {
      const { count } = await sb
        .from('spotted_sightings')
        .select('id', { count: 'exact', head: true })
        .eq('spotted_slip_id', sid);
      if ((count ?? 0) === 0) {
        await sb.from('spotted_slips').delete().eq('id', sid);
      }
    }
    res.status(204).end();
  });

  return r;
}
