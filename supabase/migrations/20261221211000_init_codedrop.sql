-- CodeDrop initial Postgres schema for Supabase
-- Replaces MongoDB/Mongoose collections with relational tables, RLS, and atomic RPCs.

create extension if not exists pgcrypto;

-- Helper: keep updated_at fresh
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ── Users & follows ──────────────────────────────────────────────────────────

create table public.users (
  id uuid primary key default gen_random_uuid(),
  auth_uid uuid unique references auth.users(id) on delete set null,
  phone text unique,
  handle text unique check (handle is null or handle ~ '^[a-z0-9_]{3,20}$'),
  display_name text,
  role text not null default 'user' check (role in ('user', 'tipster', 'admin')),
  id_verified boolean not null default false,
  id_provider text,
  id_provider_ref text,
  over18_confirmed boolean not null default false,
  main_bookie text check (main_bookie is null or main_bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  favourite_bookies text[] not null default '{}',
  favourite_clubs text[] not null default '{}',
  unit_naira integer not null default 1000 check (unit_naira >= 100 and unit_naira <= 1000000),
  onboarded_at timestamptz,
  expo_push_tokens text[] not null default '{}',
  push_prefs jsonb not null default '{"tipsterPick":true,"betSettled":true,"roomLive":true,"mention":true,"escrow":true,"quietHoursStart":1,"quietHoursEnd":7}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_users_updated_at before update on public.users
  for each row execute function public.set_updated_at();

create table public.follows (
  follower_id uuid not null references public.users(id) on delete cascade,
  tipster_id uuid not null references public.users(id) on delete cascade,
  alerts boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (follower_id, tipster_id),
  check (follower_id <> tipster_id)
);
create index idx_follows_tipster on public.follows (tipster_id);

-- ── Verified picks (commit-reveal) ───────────────────────────────────────────

create table public.picks (
  id uuid primary key default gen_random_uuid(),
  tipster_id uuid not null references public.users(id) on delete cascade,
  bookie text check (bookie is null or bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text,
  legs jsonb not null,
  total_odds double precision not null,
  stake_units double precision not null check (stake_units >= 0.1 and stake_units <= 10),
  note text check (note is null or char_length(note) <= 500),
  visibility text not null default 'public' check (visibility in ('public', 'vip')),
  verification text not null default 'pick' check (verification in ('pick', 'receipt', 'stake')),
  source_verified boolean not null default false,
  locked_at timestamptz not null,
  first_kickoff timestamptz not null,
  commit_hash text not null unique,
  salt text not null,
  revealed boolean not null default false,
  anchor_tx text,
  merkle_root text,
  merkle_proof text[],
  result text not null default 'pending' check (result in ('pending', 'won', 'lost', 'void')),
  profit_units double precision not null default 0,
  clv double precision,
  settled_at timestamptz,
  copy_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_picks_upcoming on public.picks (result, first_kickoff) where result = 'pending';
create index idx_picks_tipster_settled on public.picks (tipster_id, settled_at) where result in ('won', 'lost', 'void');
create index idx_picks_locked_at on public.picks (locked_at desc);
create index idx_picks_unanchored on public.picks (locked_at asc) where anchor_tx is null;

create trigger trg_picks_updated_at before update on public.picks
  for each row execute function public.set_updated_at();

create table public.copies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  pick_id uuid references public.picks(id) on delete set null,
  spotted_slip_key text,
  bookie text check (bookie is null or bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  odds_at_copy double precision,
  created_at timestamptz not null default now()
);
create index idx_copies_user on public.copies (user_id, created_at desc);
create index idx_copies_pick on public.copies (pick_id);

-- ── Spotted codes from Telegram / X ──────────────────────────────────────────

create table public.spotted_slips (
  id uuid primary key default gen_random_uuid(),
  slip_key text not null unique,
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text not null,
  legs jsonb not null,
  total_odds double precision not null,
  first_kickoff timestamptz not null,
  first_sighting jsonb not null,
  result text not null default 'pending' check (result in ('pending', 'won', 'lost', 'void')),
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_spotted_upcoming on public.spotted_slips (first_kickoff) where result = 'pending';
create index idx_spotted_settled_at on public.spotted_slips (settled_at desc) where result = 'won';

create trigger trg_spotted_slips_updated_at before update on public.spotted_slips
  for each row execute function public.set_updated_at();

create table public.spotted_sightings (
  id uuid primary key default gen_random_uuid(),
  spotted_slip_id uuid not null references public.spotted_slips(id) on delete cascade,
  source text not null check (source in ('telegram', 'x')),
  channel text not null,
  message_id text not null,
  url text,
  posted_at timestamptz not null,
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text not null,
  unique (spotted_slip_id, channel)
);
create index idx_sightings_channel on public.spotted_sightings (channel, spotted_slip_id);

create table public.channels (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'telegram' check (source in ('telegram', 'x')),
  username text not null,
  title text,
  enabled boolean not null default true,
  joined_at timestamptz,
  claimed_by uuid references public.users(id) on delete set null,
  claim_requested_by uuid references public.users(id) on delete set null,
  claim_token text,
  opted_out boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, username)
);
create index idx_channels_claim_token on public.channels (claim_token) where claim_token is not null;

create trigger trg_channels_updated_at before update on public.channels
  for each row execute function public.set_updated_at();

-- ── Resolver cache ───────────────────────────────────────────────────────────

create table public.code_cache (
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text not null,
  slip jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (bookie, code)
);
create index idx_code_cache_created on public.code_cache (created_at);

create trigger trg_code_cache_updated_at before update on public.code_cache
  for each row execute function public.set_updated_at();

-- ── User bets tracker ────────────────────────────────────────────────────────

create table public.user_bets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text,
  legs jsonb not null,
  stake_naira numeric(14,2) not null check (stake_naira >= 1),
  source text not null check (source in ('copied', 'own', 'imported')),
  pick_id uuid references public.picks(id) on delete set null,
  result text not null default 'pending' check (result in ('pending', 'won', 'lost', 'void')),
  return_naira numeric(14,2) not null default 0,
  first_kickoff timestamptz not null,
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_user_bets_user_created on public.user_bets (user_id, created_at desc);
create index idx_user_bets_user_settled on public.user_bets (user_id, settled_at desc);
create index idx_user_bets_pending on public.user_bets (first_kickoff) where result = 'pending';

create trigger trg_user_bets_updated_at before update on public.user_bets
  for each row execute function public.set_updated_at();

-- ── Notifications, odds snapshots, job runs ──────────────────────────────────

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  type text not null check (type in ('channel_claimed','tipster_pick','bet_settled','room_live','mention','escrow')),
  title text not null,
  body text not null,
  data jsonb,
  read_at timestamptz,
  pushed_at timestamptz,
  created_at timestamptz not null default now()
);
create index idx_notifications_user on public.notifications (user_id, created_at desc);

create table public.odds_snapshots (
  id uuid primary key default gen_random_uuid(),
  pick_id uuid not null references public.picks(id) on delete cascade,
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet')),
  code text not null,
  captured_at timestamptz not null,
  legs jsonb not null,
  created_at timestamptz not null default now()
);
create index idx_odds_snapshots_pick on public.odds_snapshots (pick_id, captured_at desc);

create table public.job_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  finished_at timestamptz not null,
  ok boolean not null,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index idx_job_runs_job_finished on public.job_runs (job, finished_at desc);

-- ── Wallet ledger, subscriptions, spend limits ───────────────────────────────

create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  account text not null,
  debit numeric(14,2) not null default 0 check (debit >= 0),
  credit numeric(14,2) not null default 0 check (credit >= 0),
  ref text not null,
  memo text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  check (debit > 0 or credit > 0)
);
create unique index idx_ledger_idempotency on public.ledger_entries (idempotency_key) where idempotency_key is not null;
create index idx_ledger_account on public.ledger_entries (account, created_at desc);
create index idx_ledger_ref on public.ledger_entries (ref);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  subscriber_id uuid not null references public.users(id) on delete cascade,
  tipster_id uuid not null references public.users(id) on delete cascade,
  amount_naira numeric(14,2) not null check (amount_naira > 0),
  period_start timestamptz not null,
  period_end timestamptz not null,
  status text not null default 'escrow' check (status in ('escrow', 'released', 'partial_refund', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_subs_subscriber on public.subscriptions (subscriber_id, created_at desc);
create index idx_subs_active_lookup on public.subscriptions (subscriber_id, tipster_id, period_end) where status in ('escrow', 'released');
create index idx_subs_due on public.subscriptions (period_end) where status = 'escrow';

create trigger trg_subscriptions_updated_at before update on public.subscriptions
  for each row execute function public.set_updated_at();

create table public.spend_limits (
  user_id uuid primary key references public.users(id) on delete cascade,
  weekly_limit_naira numeric(14,2) not null default 50000 check (weekly_limit_naira >= 0),
  pending_limit_naira numeric(14,2),
  pending_limit_effective_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_spend_limits_updated_at before update on public.spend_limits
  for each row execute function public.set_updated_at();

-- ── Rooms & moderation ───────────────────────────────────────────────────────

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('fixture', 'club', 'tipster', 'general')),
  key text not null,
  title text not null,
  slow_mode_ms integer not null default 5000,
  opens_at timestamptz,
  closes_at timestamptz,
  closed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, key)
);

create trigger trg_rooms_updated_at before update on public.rooms
  for each row execute function public.set_updated_at();

create table public.room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  author_label text,
  kind text not null default 'text' check (kind in ('text', 'slip', 'system', 'poll')),
  text text check (text is null or char_length(text) <= 500),
  pick_id uuid references public.picks(id) on delete set null,
  poll jsonb,
  agree_count integer not null default 0,
  report_count integer not null default 0,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create index idx_room_messages_room on public.room_messages (room_id, created_at desc);
create index idx_room_messages_reported on public.room_messages (report_count desc, created_at desc) where report_count >= 1;

create table public.room_message_agrees (
  message_id uuid not null references public.room_messages(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create table public.room_message_reports (
  message_id uuid not null references public.room_messages(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create table public.room_bans (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  muted_until timestamptz,
  banned boolean not null default false,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create trigger trg_room_bans_updated_at before update on public.room_bans
  for each row execute function public.set_updated_at();

-- ── Atomic RPCs (server-only / service_role) ─────────────────────────────────

create or replace function public.ledger_balance(p_account text)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(credit - debit), 0)::numeric(14,2)
  from public.ledger_entries
  where account = p_account;
$$;

create or replace function public.ledger_transfer(
  p_from text,
  p_to text,
  p_amount numeric,
  p_ref text,
  p_memo text default null,
  p_idempotency_key text default null,
  p_allow_overdraft boolean default false
)
returns numeric
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_bal numeric(14,2);
  v_from_key text;
  v_to_key text;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be positive' using errcode = '22023';
  end if;

  if p_idempotency_key is not null then
    v_from_key := p_idempotency_key || ':from';
    v_to_key := p_idempotency_key || ':to';
    if exists (select 1 from public.ledger_entries where idempotency_key = v_from_key) then
      return public.ledger_balance(p_from);
    end if;
  end if;

  -- Serialise concurrent debits from the same account within this transaction
  perform pg_advisory_xact_lock(hashtext(p_from));

  select coalesce(sum(credit - debit), 0)::numeric(14,2)
    into v_bal
  from public.ledger_entries
  where account = p_from;

  if not p_allow_overdraft and v_bal < p_amount then
    raise exception 'Insufficient balance' using errcode = 'P0002';
  end if;

  insert into public.ledger_entries (account, debit, credit, ref, memo, idempotency_key)
  values (p_from, p_amount, 0, p_ref, p_memo, v_from_key);

  insert into public.ledger_entries (account, debit, credit, ref, memo, idempotency_key)
  values (p_to, 0, p_amount, p_ref, p_memo, v_to_key);

  return v_bal - p_amount;
end;
$$;

create or replace function public.room_agree_message(p_message_id uuid, p_user_id uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not exists (select 1 from public.room_messages where id = p_message_id and hidden = false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;

  insert into public.room_message_agrees (message_id, user_id)
  values (p_message_id, p_user_id)
  on conflict do nothing;

  select count(*)::integer into v_count
  from public.room_message_agrees
  where message_id = p_message_id;

  update public.room_messages set agree_count = v_count where id = p_message_id;
  return v_count;
end;
$$;

create or replace function public.room_report_message(p_message_id uuid, p_user_id uuid)
returns table(report_count integer, hidden boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_hidden boolean;
begin
  if not exists (select 1 from public.room_messages where id = p_message_id and public.room_messages.hidden = false) then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;

  insert into public.room_message_reports (message_id, user_id)
  values (p_message_id, p_user_id)
  on conflict do nothing;

  select count(*)::integer into v_count
  from public.room_message_reports
  where message_id = p_message_id;

  v_hidden := v_count >= 5;
  update public.room_messages
    set report_count = v_count, hidden = public.room_messages.hidden or v_hidden
  where id = p_message_id;

  return query select v_count, v_hidden;
end;
$$;

create or replace function public.channel_stats_batch(p_channels text[])
returns table(channel text, settled bigint, won bigint, profit_units double precision)
language sql
stable
security invoker
set search_path = ''
as $$
  with distinct_slips as (
    select distinct si.channel, ss.id as slip_id, ss.result, ss.total_odds
    from public.spotted_sightings si
    join public.spotted_slips ss on ss.id = si.spotted_slip_id
    where si.channel = any(p_channels)
      and ss.result in ('won', 'lost')
  )
  select
    d.channel,
    count(*)::bigint as settled,
    count(*) filter (where d.result = 'won')::bigint as won,
    coalesce(sum(case when d.result = 'won' then d.total_odds - 1 else -1 end), 0)::double precision as profit_units
  from distinct_slips d
  group by d.channel;
$$;

create or replace function public.tipster_stats_batch(p_tipster_ids uuid[])
returns table(tipster_id uuid, settled bigint, won bigint, profit_units double precision)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    p.tipster_id,
    count(*)::bigint as settled,
    count(*) filter (where p.result = 'won')::bigint as won,
    coalesce(sum(p.profit_units), 0)::double precision as profit_units
  from public.picks p
  where p.tipster_id = any(p_tipster_ids)
    and p.result in ('won', 'lost')
  group by p.tipster_id;
$$;

-- Restrict RPC execution to service_role only
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.ledger_balance(text) from public, anon, authenticated;
revoke all on function public.ledger_transfer(text, text, numeric, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.room_agree_message(uuid, uuid) from public, anon, authenticated;
revoke all on function public.room_report_message(uuid, uuid) from public, anon, authenticated;
revoke all on function public.channel_stats_batch(text[]) from public, anon, authenticated;
revoke all on function public.tipster_stats_batch(uuid[]) from public, anon, authenticated;

grant execute on function public.ledger_balance(text) to service_role;
grant execute on function public.ledger_transfer(text, text, numeric, text, text, text, boolean) to service_role;
grant execute on function public.room_agree_message(uuid, uuid) to service_role;
grant execute on function public.room_report_message(uuid, uuid) to service_role;
grant execute on function public.channel_stats_batch(text[]) to service_role;
grant execute on function public.tipster_stats_batch(uuid[]) to service_role;

-- ── RLS: default deny everywhere; Realtime read-only on rooms & visible msgs ─

alter table public.users enable row level security;
alter table public.follows enable row level security;
alter table public.picks enable row level security;
alter table public.copies enable row level security;
alter table public.spotted_slips enable row level security;
alter table public.spotted_sightings enable row level security;
alter table public.channels enable row level security;
alter table public.code_cache enable row level security;
alter table public.user_bets enable row level security;
alter table public.notifications enable row level security;
alter table public.odds_snapshots enable row level security;
alter table public.job_runs enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.subscriptions enable row level security;
alter table public.spend_limits enable row level security;
alter table public.rooms enable row level security;
alter table public.room_messages enable row level security;
alter table public.room_message_agrees enable row level security;
alter table public.room_message_reports enable row level security;
alter table public.room_bans enable row level security;

-- Revoke Data API privileges from public client roles on all private tables
revoke all on public.users, public.follows, public.picks, public.copies,
  public.spotted_slips, public.spotted_sightings, public.channels, public.code_cache,
  public.user_bets, public.notifications, public.odds_snapshots, public.job_runs,
  public.ledger_entries, public.subscriptions, public.spend_limits,
  public.room_message_agrees, public.room_message_reports, public.room_bans
  from anon, authenticated;

-- Rooms & visible room messages: readable for Supabase Realtime live updates
revoke all on public.rooms, public.room_messages from anon, authenticated;
grant select on public.rooms to anon, authenticated;
grant select (id, room_id, kind, text, pick_id, poll, author_label, agree_count, hidden, created_at)
  on public.room_messages to anon, authenticated;

create policy "Public rooms are viewable" on public.rooms
  for select
  to anon, authenticated
  using (closed = false);

create policy "Visible room messages are viewable" on public.room_messages
  for select
  to anon, authenticated
  using (hidden = false);

-- Enable Supabase Realtime for room_messages
alter publication supabase_realtime add table public.room_messages;

-- Seed default general room
insert into public.rooms (kind, key, title, slow_mode_ms)
values ('general', 'general', 'General banter', 3000)
on conflict (kind, key) do nothing;
