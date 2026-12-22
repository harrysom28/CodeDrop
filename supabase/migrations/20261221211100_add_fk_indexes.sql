-- Covering indexes for foreign keys flagged by Supabase performance advisor
create index if not exists idx_channels_claimed_by on public.channels (claimed_by) where claimed_by is not null;
create index if not exists idx_channels_claim_requested_by on public.channels (claim_requested_by) where claim_requested_by is not null;
create index if not exists idx_room_bans_user on public.room_bans (user_id);
create index if not exists idx_room_message_agrees_user on public.room_message_agrees (user_id);
create index if not exists idx_room_message_reports_user on public.room_message_reports (user_id);
create index if not exists idx_room_messages_pick on public.room_messages (pick_id) where pick_id is not null;
create index if not exists idx_room_messages_user on public.room_messages (user_id);
create index if not exists idx_subscriptions_tipster on public.subscriptions (tipster_id);
create index if not exists idx_user_bets_pick on public.user_bets (pick_id) where pick_id is not null;
