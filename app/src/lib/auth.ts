import { ApiError, apiGet, apiPost, setAgeUnconfirmedHandler } from '@/lib/api';
import { useSession } from '@/lib/session';
import { authMode, getSupabaseClient } from '@/lib/supabase';
import type { ApiUser } from '@codedrop/shared';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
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
  useSession.getState().setCodeSent({ email, at: Date.now() });
  return 'code_sent';
}

export async function verifyEmailCode(email: string, token: string) {
  const sb = requireClient();
  // If the code already worked but loading the profile failed, don't spend the code twice.
  const { data } = await sb.auth.getSession();
  if (data.session?.user.email !== email.trim().toLowerCase()) {
    const { error } = await sb.auth.verifyOtp({ email: email.trim().toLowerCase(), token, type: 'email' });
    if (error?.code === 'otp_expired') throw new Error('That code is wrong or has expired. Use the one in the latest email, or get a new one.');
    if (error) throw error;
  }
  await loadProfile();
  useSession.getState().setCodeSent(null);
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
 * Go to an onboarding step because the account changed under an open screen. Call it right beside the
 * session change: leaving it to the route guards alone sends the navigator into an endless loop.
 */
function goTo(step: '/(onboarding)/email' | '/(onboarding)/age') {
  try {
    router.replace(step);
  } catch {
    // The app is still starting, so nothing is open yet and the first screen will choose correctly.
  }
}

let rechecking = false;
/** The saved profile is out of date. Reload it so the guards show the age step, or sign-in if the account is gone. */
async function recheckProfile() {
  if (rechecking) return;
  rechecking = true;
  try {
    const user = await apiGet<ApiUser>('/me');
    useSession.getState().setSession({ userId: user.id, user });
    if (!user.over18Confirmed) goTo('/(onboarding)/age');
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      await signOut();
      goTo('/(onboarding)/email');
    }
  } finally {
    rechecking = false;
  }
}

/**
 * Keep our stored profile in step with Supabase: when its session is missing or can't be
 * refreshed, sign out here too. Call after the local session store has loaded.
 */
export function startAuthSync(): () => void {
  setAgeUnconfirmedHandler(() => void recheckProfile());
  const sb = authMode === 'supabase' ? getSupabaseClient() : null;
  if (!sb) return () => undefined;

  const { data } = sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && !session)) {
      const wasSignedIn = Boolean(useSession.getState().userId);
      useSession.getState().signOut();
      if (wasSignedIn) goTo('/(onboarding)/email');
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
