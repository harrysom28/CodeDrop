import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { togglePick, type SlipPick } from './betSlip';

interface SlipState {
  picks: SlipPick[];
  stake: number;
  /** The last tap was refused because the slip holds no more games. */
  full: boolean;
  toggle: (pick: SlipPick) => void;
  setPicks: (picks: SlipPick[]) => void;
  setStake: (stake: number) => void;
  clear: () => void;
}

/** The slip being built. Kept on the phone, so it survives moving between screens and closing the app. */
export const useSlip = create<SlipState>()(
  persist(
    (set) => ({
      picks: [],
      stake: 100,
      full: false,
      toggle: (pick) => set((s) => togglePick(s.picks, pick)),
      setPicks: (picks) => set({ picks, full: false }),
      setStake: (stake) => set({ stake }),
      clear: () => set({ picks: [], stake: 100, full: false }),
    }),
    {
      name: 'codedrop-slip',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ picks: s.picks, stake: s.stake }),
    },
  ),
);
