import { HttpError } from '../errors.js';
import { getSupabase, unwrap } from '../supabase.js';

export interface AuthIdentity {
  authUid: string;
  /** Only set when Supabase has confirmed the address. */
  email?: string;
}

export interface DbUserRow {
  id: string;
  auth_uid: string | null;
  email: string | null;
  phone: string | null;
  handle: string | null;
  display_name: string | null;
  role: string;
  id_verified: boolean;
  id_provider: string | null;
  id_provider_ref: string | null;
  over18_confirmed: boolean;
  main_bookie: string | null;
  favourite_bookies: string[] | null;
  favourite_clubs: string[] | null;
  unit_naira: number;
  onboarded_at: string | null;
  expo_push_tokens: string[] | null;
  push_prefs: Record<string, boolean | number> | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

async function findByAuthUid(authUid: string) {
  return unwrap(
    await getSupabase().from('users').select('id, email, deleted_at').eq('auth_uid', authUid).maybeSingle(),
    'users lookup by auth_uid',
  );
}

/** Find or create the public.users row for a verified Supabase Auth identity. */
export async function upsertSupabaseUser(identity: AuthIdentity): Promise<string> {
  const sb = getSupabase();
  const email = identity.email ? normalizeEmail(identity.email) : undefined;

  const byAuth = await findByAuthUid(identity.authUid);
  if (byAuth) {
    if (byAuth.deleted_at) throw new HttpError(401, 'This account was deleted');
    if (email && byAuth.email !== email) {
      unwrap(await sb.from('users').update({ email }).eq('id', byAuth.id), 'users email sync');
    }
    return byAuth.id as string;
  }

  if (email) {
    // Only adopt a profile no other sign-in owns.
    const linked = unwrap(
      await sb
        .from('users')
        .update({ auth_uid: identity.authUid })
        .eq('email', email)
        .is('auth_uid', null)
        .select('id')
        .maybeSingle(),
      'users link by email',
    );
    if (linked) return linked.id as string;
  }

  const { data, error } = await sb
    .from('users')
    .insert({ auth_uid: identity.authUid, email: email ?? null })
    .select('id')
    .single();
  if (error) {
    // Two first requests can race; the loser uses the row the winner created.
    const winner = error.code === '23505' ? await findByAuthUid(identity.authUid) : null;
    if (winner) return winner.id as string;
    // The login was deleted while this request was in flight.
    if (error.code === '23503') throw new HttpError(401, 'Invalid or expired token');
    throw new Error(`users create: ${error.message}`);
  }
  return data.id as string;
}

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

export function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase();
}

export function assertValidHandle(handle: string) {
  if (!HANDLE_RE.test(handle)) {
    throw new HttpError(400, 'Handle must be 3–20 characters: lowercase letters, digits, underscore');
  }
}

/** Everything one person may see about another. Add a field here only if it is meant to be public. */
export function presentPublicProfile(
  user: Pick<DbUserRow, 'id' | 'handle' | 'display_name' | 'id_verified' | 'created_at'>,
) {
  return {
    id: user.id,
    handle: user.handle ?? null,
    displayName: user.display_name ?? null,
    idVerified: user.id_verified,
    createdAt: user.created_at,
  };
}

/** The signed-in person's own profile. Never send this for anyone else. */
export function presentUser(user: DbUserRow) {
  const fav = user.favourite_bookies && user.favourite_bookies.length
    ? user.favourite_bookies
    : user.main_bookie
      ? [user.main_bookie]
      : [];
  return {
    id: user.id,
    email: user.email ?? null,
    phone: user.phone ?? null,
    handle: user.handle ?? null,
    displayName: user.display_name ?? null,
    role: user.role,
    idVerified: user.id_verified,
    over18Confirmed: user.over18_confirmed,
    mainBookie: user.main_bookie ?? null,
    favouriteBookies: fav,
    favouriteClubs: user.favourite_clubs ?? [],
    unitNaira: user.unit_naira ?? 1000,
    onboardedAt: user.onboarded_at ?? null,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
  };
}
