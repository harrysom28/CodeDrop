import { apiGet, apiPost } from '@/lib/api';
import { useSession } from '@/lib/session';
import { authMode, getSupabaseClient } from '@/lib/supabase';
import type { ApiUser } from '@codedrop/shared';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { AppState } from 'react-native';

export type OAuthProvider = 'google' | 'apple';

export const OAUTH_LABELS: Record<OAuthProvider, string> = {
  google: 'Continue with Google',
  apple: 'Continue with Apple',
};

/** Extra sign-in buttons. List a provider only once it's enabled in the Supabase dashboard. */
export const oauthProviders: OAuthProvider[] =
  authMode === 'supabase'
    ? (process.env.EXPO_PUBLIC_AUTH_PROVIDERS ?? '')
        .split(',')
        .map((p: string) => p.trim().toLowerCase())
        .filter((p: string): p is OAuthProvider => p === 'google' || p === 'apple')
    : [];

function requireClient() {
  const sb = getSupabaseClient();
  if (!sb) throw new Error('Sign-in is not set up in this build.');
  return sb;
}

/** Load our own profile for whoever is signed in; the server creates it on first request. */
async function loadProfile() {
  const user = await apiGet<ApiUser>('/me');
  useSession.getState().setSession({ userId: user.id, user });
}

/** Email a one-time code. In dev mode this signs straight in and returns 'signed_in'. */
export async function sendEmailCode(rawEmail: string): Promise<'code_sent' | 'signed_in'> {
  const email = rawEmail.trim().toLowerCase();
  if (authMode === 'dev') {
    const user = await apiPost<ApiUser>('/dev/login', { email });
    useSession.getState().setSession({ userId: user.id, user });
    return 'signed_in';
  }
  const { error } = await requireClient().auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
  return 'code_sent';
}

export async function verifyEmailCode(email: string, token: string) {
  const sb = requireClient();
  // If the code already worked but loading the profile failed, don't spend the code twice.
  const { data } = await sb.auth.getSession();
  if (data.session?.user.email !== email.trim().toLowerCase()) {
    const { error } = await sb.auth.verifyOtp({ email: email.trim().toLowerCase(), token, type: 'email' });
    if (error) throw error;
  }
  await loadProfile();
}

/** Returns false when the person closes the browser without finishing. */
export async function signInWithProvider(provider: OAuthProvider): Promise<boolean> {
  const sb = requireClient();
  const redirectTo = Linking.createURL('auth-callback');
  const { data, error } = await sb.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error) throw error;

  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== 'success') return false;

  const params = Linking.parse(result.url).queryParams ?? {};
  if (typeof params.code !== 'string') {
    throw new Error(typeof params.error_description === 'string' ? params.error_description : 'Sign-in failed. Try again.');
  }
  const exchanged = await sb.auth.exchangeCodeForSession(params.code);
  if (exchanged.error) throw exchanged.error;
  await loadProfile();
  return true;
}

export async function signOut() {
  if (authMode === 'supabase') {
    await getSupabaseClient()?.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  useSession.getState().signOut();
}

/**
 * Keep our stored profile in step with Supabase: when its session is missing or can't be
 * refreshed, sign out here too. Call after the local session store has loaded.
 */
export function startAuthSync(): () => void {
  const sb = authMode === 'supabase' ? getSupabaseClient() : null;
  if (!sb) return () => undefined;

  const { data } = sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && !session)) {
      useSession.getState().signOut();
    }
  });
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') void sb.auth.startAutoRefresh();
    else void sb.auth.stopAutoRefresh();
  });
  return () => {
    data.subscription.unsubscribe();
    appState.remove();
  };
}
