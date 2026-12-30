import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { useSlip } from './slipStore';
import { authMode, getSupabaseClient } from './supabase';
import type { ApiUser } from '@codedrop/shared';
import type { CodeSent } from './emailCode';

interface SessionState {
  userId: string | null;
  user: ApiUser | null;
  lowData: boolean;
  hydrated: boolean;
  /** The last sign-in code we emailed, until it's used. */
  codeSent: CodeSent | null;
  setSession: (s: { userId?: string | null; user?: ApiUser | null }) => void;
  setLowData: (v: boolean) => void;
  setCodeSent: (v: CodeSent | null) => void;
  signOut: () => void;
}

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      userId: null,
      user: null,
      lowData: false,
      hydrated: false,
      codeSent: null,
      setSession: (s) => set((prev) => ({ ...prev, ...s })),
      setLowData: (lowData) => set({ lowData }),
      setCodeSent: (codeSent) => set({ codeSent }),
      signOut: () => {
        useSlip.getState().clear();
        set({ userId: null, user: null, codeSent: null });
      },
    }),
    {
      name: 'codedrop-session',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ userId: s.userId, user: s.user, lowData: s.lowData, codeSent: s.codeSent }),
      onRehydrateStorage: () => () => {
        useSession.setState({ hydrated: true });
      },
    },
  ),
);

/** Supabase refreshes an expired token inside getSession, so ask for it on every request. */
export async function authHeaders(): Promise<Record<string, string>> {
  if (authMode === 'supabase') {
    const { data } = (await getSupabaseClient()?.auth.getSession()) ?? {};
    const token = data?.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
  const { userId } = useSession.getState();
  return userId ? { 'x-user-id': userId } : {};
}
