import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { MIN_SETTLED_PICKS, PRIOR_STAKE_UNITS, rankTipsters, scoreTotals } from '../core/ranking.js';
import { HttpError } from '../errors.js';
import { requireAdmin, requireUser } from '../middleware/auth.js';
import { channelRecordFor, startChannelClaim } from '../services/claim.js';
import { annotate, consistentFeed, rankFeed } from '../core/quality.js';
import { pickCandidates, recentWinners, spottedCandidates } from '../services/feed.js';
import { presentUser, type DbUserRow } from '../services/users.js';
import { fetchAll, getSupabase, isUuid, unwrap } from '../supabase.js';

function uuidParam(v: unknown, what: string): string {
  if (!isUuid(v)) throw new HttpError(404, `${what} not found`);
  return v;
}

function usernameParam(v: unknown): string {
  if (typeof v !== 'string' || !/^@?[A-Za-z0-9_]{4,32}$/.test(v)) throw new HttpError(400, 'Invalid channel username');
  return v.replace(/^@/, '').toLowerCase();
}

/** Only source-verified (bookie-resolved) picks count toward a tipster's official record. */
async function tipsterScores(opts: { since?: string; tipsterId?: string; leaderboard?: boolean }) {
  const rows = unwrap(
    await getSupabase().rpc('tipster_totals', {
      p_since: opts.since ?? null,
      p_tipster_id: opts.tipsterId ?? null,
      p_id_verified_only: Boolean(opts.leaderboard),
      p_min_settled: opts.leaderboard ? MIN_SETTLED_PICKS : 1,
      p_prior_stake: PRIOR_STAKE_UNITS,
    }),
    'tipster_totals',
  ) as Array<{
    tipster_id: string;
    handle: string | null;
    display_name: string | null;
    settled: number;
    staked: number;
    profit: number;
    avg_clv: number | null;
    max_drawdown: number;
  }>;
  return rows.map((t) => ({
    ...scoreTotals(t.tipster_id, {
      settled: t.settled,
      staked: t.staked,
      profit: t.profit,
      avgClv: t.avg_clv ?? undefined,
      maxDrawdown: t.max_drawdown,
    }),
    tipster: { _id: t.tipster_id, id: t.tipster_id, handle: t.handle, displayName: t.display_name },
  }));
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
    const since = days ? new Date(Date.now() - days * 86_400_000).toISOString() : undefined;
    res.json({ items: rankTipsters(await tipsterScores({ since, leaderboard: true })) });
  });

  r.get('/tipsters/:id', async (req, res) => {
    const id = uuidParam(req.params.id, 'Tipster');
    const sb = getSupabase();
    const user = unwrap(await sb.from('users').select('*').eq('id', id).maybeSingle(), 'tipsters get');
    if (!user || user.deleted_at) throw new HttpError(404, 'Tipster not found');
    const [[scored], followersRes, followCheck] = await Promise.all([
      tipsterScores({ tipsterId: id }),
      sb.from('follows').select('follower_id', { count: 'exact', head: true }).eq('tipster_id', id),
      req.userId
        ? sb.from('follows').select('follower_id').eq('follower_id', req.userId).eq('tipster_id', id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const safeUser = presentUser(user as DbUserRow);
    const { phone: _phone, email: _email, ...publicTipster } = safeUser;
    void _phone;
    void _email;
    const { tipster: _tipster, ...score } = scored ?? {};
    void _tipster;
    res.json({
      tipster: publicTipster,
      score: scored ? score : null,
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
    unwrap(await sb.from('found_codes').delete().eq('source', 'telegram').eq('channel', handle), 'opt-out waiting codes');
    const affected = await fetchAll(
      (from, to) =>
        sb.from('spotted_sightings').select('spotted_slip_id').eq('channel', handle).order('id').range(from, to),
      'opt-out sightings',
    );
    unwrap(await sb.from('spotted_sightings').delete().eq('channel', handle), 'opt-out sightings delete');
    const slipIds = [...new Set(affected.map((a) => String(a.spotted_slip_id)))];
    for (const sid of slipIds) {
      const { count, error } = await sb
        .from('spotted_sightings')
        .select('id', { count: 'exact', head: true })
        .eq('spotted_slip_id', sid);
      if (error) throw new Error(`opt-out sightings count: ${error.message}`);
      if (count === 0) {
        unwrap(await sb.from('spotted_slips').delete().eq('id', sid), 'opt-out slip delete');
      }
    }
    res.status(204).end();
  });

  return r;
}
