import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { tokenStorage } from './secureStorage';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

/** 'supabase' = real sign-in. 'dev' = POST /dev/login: local work only, never in a release build. */
export const authMode: 'supabase' | 'dev' = 
  __DEV__ && process.env.EXPO_PUBLIC_AUTH_MODE === 'dev' ? 'dev' : 'supabase';

let client: SupabaseClient | null = null;

export function hasSupabaseClient(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!hasSupabaseClient()) return null;
  if (!client) {
    client = createClient(SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY!, {
      auth: {
        storage: tokenStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    });
  }
  return client;
}
