type EventName =
  | 'onboarding_completed'
  | 'pick_locked'
  | 'copy_completed'
  | 'convert_read'
  | 'bookie_opened'
  | 'follow'
  | 'room_joined'
  | 'subscription_started'
  | 'points_bet_placed'
  | 'challenge_created'
  | 'challenge_accepted';

const provider = process.env.EXPO_PUBLIC_ANALYTICS ?? 'console';

export function track(event: EventName, props?: Record<string, unknown>) {
  if (provider === 'none') return;
  // PostHog wired when keys exist. Never invent events.
  console.log('[analytics]', event, props ?? {});
}
