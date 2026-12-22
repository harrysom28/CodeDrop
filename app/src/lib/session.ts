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
  setSession: (s: { userId?: string | null; user?: ApiUser | null }) => void;
  setLowData: (v: boolean) => void;
  signOut: () => void;
}

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      userId: null,
      user: null,
      lowData: false,
      hydrated: false,
      setSession: (s) => set((prev) => ({ ...prev, ...s })),
      setLowData: (lowData) => set({ lowData }),
      signOut: () => set({ userId: null, user: null }),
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
