import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { authMode, getSupabaseClient } from './supabase';
import type { ApiUser } from '@codedrop/shared';

interface SessionState {
  userId: string | null;
  user: ApiUser | null;
  lowData: boolean;
  hydrated: boolean;
  /** The 18+ box was ticked in this sign-up. Kept in memory so a link can't supply it. */
  over18Ticked: boolean;
  setSession: (s: { userId?: string | null; user?: ApiUser | null }) => void;
  setLowData: (v: boolean) => void;
  setOver18Ticked: (v: boolean) => void;
  signOut: () => void;
}

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      userId: null,
      user: null,
      lowData: false,
      hydrated: false,
      over18Ticked: false,
      setSession: (s) => set((prev) => ({ ...prev, ...s })),
      setLowData: (lowData) => set({ lowData }),
      setOver18Ticked: (over18Ticked) => set({ over18Ticked }),
      signOut: () => set({ userId: null, user: null, over18Ticked: false }),
    }),
    {
      name: 'codedrop-session',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ userId: s.userId, user: s.user, lowData: s.lowData }),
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
