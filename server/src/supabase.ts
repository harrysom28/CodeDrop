import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config, supabaseSecretKey } from './config.js';

let client: SupabaseClient | undefined;

/**
 * Returns the server-side Supabase admin client (secret key / service_role).
 * NEVER expose this key to mobile/web clients.
 */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  const url = config.SUPABASE_URL;
  const key = supabaseSecretKey();
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in environment');
  }
  client = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return client;
}

export function setSupabaseForTests(c: SupabaseClient | undefined) {
  client = c;
}

export function hasSupabaseConfig(): boolean {
  return Boolean(config.SUPABASE_URL && supabaseSecretKey());
}

export async function checkDbHealth(): Promise<boolean> {
  if (!hasSupabaseConfig()) return false;
  try {
    const { error } = await getSupabase().from('rooms').select('id').limit(1);
    return !error;
  } catch {
    return false;
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

/** Throw a clear error if a Supabase query failed. */
export function unwrap<T>(res: { data: T; error: { message: string; code?: string } | null }, context: string): T {
  if (res.error) {
    throw new Error(`${context}: ${res.error.message}`);
  }
  return res.data;
}

/** Throw a clear error if a Supabase .single() query failed or returned null. */
export function unwrapOne<T extends Record<string, unknown>>(
  res: { data: unknown; error: { message: string; code?: string } | null },
  context: string,
): T {
  if (res.error) throw new Error(`${context}: ${res.error.message}`);
  if (res.data == null) throw new Error(`${context}: expected row but got none`);
  return res.data as T;
}

const PAGE = 1000;

/**
 * Load every row of a query. Supabase returns at most 1,000 rows per request by default and says
 * nothing about the rest. `page` must apply a stable order and `.range(from, to)`.
 */
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  context: string,
): Promise<T[]> {
  const all: T[] = [];
  for (;;) {
    const rows = unwrap(await page(all.length, all.length + PAGE - 1), context) ?? [];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}
