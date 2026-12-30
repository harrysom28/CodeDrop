import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { BOOKIES } from '../core/types.js';
import { HttpError } from '../errors.js';
import { requireUser } from '../middleware/auth.js';
import { deleteAccount } from '../services/account.js';
import { assertValidHandle, normalizeHandle, presentUser, type DbUserRow } from '../services/users.js';
import { getSupabase, unwrap } from '../supabase.js';

const Onboarding = z
  .object({
    over18Confirmed: z.literal(true),
    favouriteClubs: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
    mainBookie: z.enum(BOOKIES).optional(),
    favouriteBookies: z.array(z.enum(BOOKIES)).min(1).max(BOOKIES.length).optional(),
    unitNaira: z.number().int().min(100).max(1_000_000).default(1000),
  })
  .refine((v) => Boolean(v.mainBookie) || (v.favouriteBookies && v.favouriteBookies.length > 0), {
    message: 'Pick at least one bookie',
  });

const PatchMe = z
  .object({
    handle: z.string().trim().min(3).max(20).optional(),
    displayName: z.string().trim().min(1).max(60).optional(),
    favouriteBookies: z.array(z.enum(BOOKIES)).min(1).max(BOOKIES.length).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Send handle, displayName or favouriteBookies',
  });

export function meRouter() {
  const r = Router();

  /** Local-only: create/find a user by email so the Expo app can run without Supabase Auth. */
  r.post('/dev/login', async (req, res) => {
    if (config.AUTH_MODE !== 'dev' || config.NODE_ENV === 'production') {
      throw new HttpError(404, 'Not found');
    }
    const body = z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(254)) }).parse(req.body);
    const { email } = body;
    const sb = getSupabase();
    let user = unwrap(await sb.from('users').select('*').eq('email', email).maybeSingle(), 'dev login find');
    if (!user) {
      user = unwrap(await sb.from('users').insert({ email }).select('*').single(), 'dev login create');
    }
    res.json(presentUser(user as DbUserRow));
  });

  r.get('/me', requireUser, async (req, res) => {
    const user = unwrap(await getSupabase().from('users').select('*').eq('id', req.userId!).maybeSingle(), 'me get');
    if (!user || user.deleted_at) throw new HttpError(404, 'User not found');
    res.json(presentUser(user as DbUserRow));
  });

  r.delete('/me', requireUser, async (req, res) => {
    await deleteAccount(req.userId!);
    res.status(204).end();
  });

  r.post('/me/onboarding', requireUser, async (req, res) => {
    const body = Onboarding.parse(req.body);
    const favouriteBookies = [...new Set(body.favouriteBookies?.length ? body.favouriteBookies : [body.mainBookie!])];
    const mainBookie = favouriteBookies[0];
    const user = unwrap(
      await getSupabase()
        .from('users')
        .update({
          over18_confirmed: true,
          favourite_clubs: body.favouriteClubs,
          main_bookie: mainBookie,
          favourite_bookies: favouriteBookies,
          unit_naira: body.unitNaira,
          onboarded_at: new Date().toISOString(),
        })
        .eq('id', req.userId!)
        .select('*')
        .maybeSingle(),
      'me onboarding',
    );
    if (!user) throw new HttpError(404, 'User not found');
    res.json(presentUser(user as DbUserRow));
  });

  r.patch('/me', requireUser, async (req, res) => {
    const body = PatchMe.parse(req.body);
    const sb = getSupabase();
    const patch: Record<string, unknown> = {};
    if (body.handle !== undefined) {
      const handle = normalizeHandle(body.handle);
      assertValidHandle(handle);
      const { data: taken } = await sb.from('users').select('id').eq('handle', handle).neq('id', req.userId!).maybeSingle();
      if (taken) throw new HttpError(409, 'Handle already taken');
      patch.handle = handle;
    }
    if (body.displayName !== undefined) patch.display_name = body.displayName.trim();
    if (body.favouriteBookies) {
      patch.favourite_bookies = [...new Set(body.favouriteBookies)];
      patch.main_bookie = body.favouriteBookies[0];
    }

    const { data, error } = await sb.from('users').update(patch).eq('id', req.userId!).select('*').maybeSingle();
    if (error) {
      if (error.code === '23505') throw new HttpError(409, 'Handle already taken');
      throw new Error(`me patch: ${error.message}`);
    }
    if (!data) throw new HttpError(404, 'User not found');
    res.json(presentUser(data as DbUserRow));
  });

  return r;
}
