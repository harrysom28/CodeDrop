import { track } from '@/lib/analytics';
import { apiPost } from '@/lib/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';

/** Opens a match's chat, creating it on the first visit. */
export function useOpenMatchRoom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (matchId: string) => apiPost<{ id: string }>(`/matches/${matchId}/room`),
    onSuccess: ({ id }) => {
      track('room_joined', { id });
      void qc.invalidateQueries({ queryKey: ['rooms'] });
      router.push(`/room/${id}`);
    },
  });
}
