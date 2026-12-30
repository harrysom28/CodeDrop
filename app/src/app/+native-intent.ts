import { holdLink, pathOf } from '@/lib/pendingLink';
import { useSession } from '@/lib/session';

/**
 * A link opened while signed out can only lead to a guarded screen, and for the tabs that sends the
 * navigator into an endless loop. Stay put instead, and open it after sign-in. Returning null means stay.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  const { hydrated, userId, user } = useSession.getState();
  if (initial || !hydrated || (userId && user?.over18Confirmed) || pathOf(path).startsWith('/auth-callback')) return path;
  if (pathOf(path) !== '/') holdLink(path);
  return null;
}
