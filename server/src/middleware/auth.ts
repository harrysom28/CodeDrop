import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';
import { authMode, config } from '../config.js';
import { HttpError } from '../errors.js';
import { getSupabase, isUuid } from '../supabase.js';
import { assertCanPlay } from '../services/playLimits.js';
import { upsertSupabaseUser, type AuthIdentity } from '../services/users.js';

export { HttpError };

declare module 'express-serve-static-core' {
  interface Request {
    userId?: string;
  }
}

export type TokenVerifier = (accessToken: string) => Promise<AuthIdentity>;

let injectedVerifier: TokenVerifier | undefined;

export function setTokenVerifier(verifier: TokenVerifier | undefined) {
  injectedVerifier = verifier;
}

async function defaultSupabaseVerifier(accessToken: string): Promise<AuthIdentity> {
  const sb = getSupabase();
  const { data, error } = await sb.auth.getUser(accessToken);
  if (error && isAuthRetryableFetchError(error)) {
    throw new HttpError(503, 'Sign-in is temporarily unavailable. Try again shortly.');
  }
  if (error || !data?.user) {
    throw new HttpError(401, 'Invalid or expired token');
  }
  return {
    authUid: data.user.id,
    email: data.user.email_confirmed_at ? data.user.email : undefined,
  };
}

export async function verifyBearerToken(token: string): Promise<string> {
  const verifier = injectedVerifier ?? defaultSupabaseVerifier;
  let identity: AuthIdentity;
  try {
    identity = await verifier(token);
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(401, 'Invalid or expired token');
  }
  return upsertSupabaseUser(identity);
}

/**
 * Populates req.userId when a credential is present.
 * - AUTH_MODE=dev: trusts `x-user-id` (UUID). Refused in production.
 * - AUTH_MODE=supabase: verifies Bearer JWT via Supabase Auth and upserts public.users.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    if (authMode() === 'supabase') {
      const header = req.header('authorization');
      if (!header?.startsWith('Bearer ')) return next();
      const token = header.slice('Bearer '.length).trim();
      if (!token) return next();
      req.userId = await verifyBearerToken(token);
      return next();
    }

    if (config.NODE_ENV === 'production') {
      return next(new HttpError(500, 'AUTH_MODE=dev is not allowed in production'));
    }
    const id = req.header('x-user-id');
    if (isUuid(id)) req.userId = id;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.userId) return next(new HttpError(401, 'Sign in required'));
  next();
}

/** For betting content and actions: signed-in people must be 18+, not on a break, and within today's time. */
export async function playGate(req: Request, _res: Response, next: NextFunction) {
  try {
    if (req.userId) await assertCanPlay(req.userId);
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.userId || !config.ADMIN_USER_IDS.includes(req.userId)) {
    return next(new HttpError(403, 'Admins only'));
  }
  next();
}
