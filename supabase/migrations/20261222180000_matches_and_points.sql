-- Real matches with forecasts, and points: play money for house bets and challenges between members.
-- Points can't be withdrawn, sent to someone or swapped for anything. They never touch ledger_entries.

create table public.fixtures (
  id uuid primary key default gen_random_uuid(),
  source_id text not null unique,
  league text not null,
  country text,
  home_team text not null,
  away_team text not null,
  kickoff timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'finished', 'void')),
  home_goals integer check (home_goals >= 0),
  away_goals integer check (away_goals >= 0),
  odds jsonb,
  options jsonb not null default '[]',
  form jsonb not null default '{}',
  -- Our one pick. Frozen at kickoff, so the record can't be tidied up afterwards.
  pick jsonb,
  pick_result text not null default 'pending' check (pick_result in ('pending', 'won', 'lost', 'void')),
  updated_at timestamptz not null default now(),
  check (status <> 'finished' or (home_goals is not null and away_goals is not null))
);
create index idx_fixtures_status_kickoff on public.fixtures (status, kickoff);

create table public.points_accounts (
  user_id uuid primary key references public.users(id) on delete cascade,
  balance integer not null default 0 check (balance >= 0),
  created_at timestamptz not null default now()
);

create table public.points_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  amount integer not null check (amount <> 0),
  kind text not null check (kind in ('welcome', 'daily', 'purchase', 'stake', 'win', 'refund')),
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);
create index idx_points_entries_user on public.points_entries (user_id, created_at desc);

create table public.wagers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  legs jsonb not null,
  stake integer not null check (stake > 0),
  odds numeric(12,2) not null check (odds > 1),
  result text not null default 'pending' check (result in ('pending', 'won', 'lost', 'void')),
  payout integer not null default 0 check (payout >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index idx_wagers_user on public.wagers (user_id, created_at desc);
create index idx_wagers_pending on public.wagers (created_at) where result = 'pending';

-- The creator says something will happen; whoever accepts says it won't.
create table public.challenges (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.users(id) on delete cascade,
  opponent_id uuid references public.users(id) on delete cascade,
  fixture_id uuid not null references public.fixtures(id) on delete cascade,
  market text not null,
  selection text not null,
  label text not null,
  creator_stake integer not null check (creator_stake > 0),
  opponent_stake integer not null check (opponent_stake > 0),
  status text not null default 'open' check (status in ('open', 'accepted', 'won', 'lost', 'void', 'cancelled')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  check (opponent_id is null or opponent_id <> creator_id)
);
create index idx_challenges_fixture on public.challenges (fixture_id, status);
create index idx_challenges_creator on public.challenges (creator_id, created_at desc);
create index idx_challenges_opponent on public.challenges (opponent_id, created_at desc);

alter table public.fixtures enable row level security;
alter table public.points_accounts enable row level security;
alter table public.points_entries enable row level security;
alter table public.wagers enable row level security;
alter table public.challenges enable row level security;
revoke all on public.fixtures, public.points_accounts, public.points_entries, public.wagers, public.challenges
  from anon, authenticated;
grant all on public.fixtures, public.points_accounts, public.points_entries, public.wagers, public.challenges
  to service_role;

-- ── Points ───────────────────────────────────────────────────────────────────

-- The only way a balance changes. Repeating a key does nothing. Opening an account adds the welcome points.
create or replace function public.points_apply(p_user_id uuid, p_amount integer, p_kind text, p_key text)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_balance integer;
begin
  -- Nothing is paid to, or opened for, someone who has deleted their account.
  perform 1 from public.users u where u.id = p_user_id and u.deleted_at is null for share;
  if not found then
    return 0;
  end if;

  insert into public.points_accounts (user_id, balance) values (p_user_id, 1000) on conflict do nothing;
  if found then
    insert into public.points_entries (user_id, amount, kind, idempotency_key)
    values (p_user_id, 1000, 'welcome', 'welcome:' || p_user_id::text);
  end if;

  select a.balance into v_balance from public.points_accounts a where a.user_id = p_user_id for update;
  if p_amount = 0 then
    return v_balance;
  end if;

  insert into public.points_entries (user_id, amount, kind, idempotency_key)
  values (p_user_id, p_amount, p_kind, p_key) on conflict (idempotency_key) do nothing;
  if not found then
    return v_balance;
  end if;
  if v_balance + p_amount < 0 then
    raise exception 'Not enough points' using errcode = 'P0010';
  end if;
  update public.points_accounts set balance = balance + p_amount where user_id = p_user_id returning balance into v_balance;
  return v_balance;
end;
$$;

create or replace function public.points_status(p_user_id uuid)
returns table(balance integer, daily_ready boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_balance integer := public.points_apply(p_user_id, 0, 'daily', '');
begin
  return query select v_balance, not exists (
    select 1 from public.points_entries e
    where e.idempotency_key = 'daily:' || p_user_id::text || ':' || (now() at time zone 'Africa/Lagos')::date::text
  );
end;
$$;

create or replace function public.points_daily(p_user_id uuid)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select public.points_apply(p_user_id, 100, 'daily',
    'daily:' || p_user_id::text || ':' || (now() at time zone 'Africa/Lagos')::date::text);
$$;

-- ── House bets ───────────────────────────────────────────────────────────────

create or replace function public.place_wager(p_user_id uuid, p_legs jsonb, p_stake integer, p_odds numeric)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
begin
  if exists (
    select 1 from jsonb_array_elements(p_legs) l
    left join public.fixtures f on f.id = (l->>'fixtureId')::uuid
    where f.id is null or f.status <> 'scheduled' or f.kickoff <= now()
  ) then
    raise exception 'Game started' using errcode = 'P0011';
  end if;
  perform public.points_apply(p_user_id, -p_stake, 'stake', 'wager:' || v_id::text);
  insert into public.wagers (id, user_id, legs, stake, odds) values (v_id, p_user_id, p_legs, p_stake, p_odds);
  return v_id;
end;
$$;

create or replace function public.settle_wager(p_id uuid, p_legs jsonb, p_result text, p_payout integer)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid;
begin
  update public.wagers set legs = p_legs, result = p_result, payout = p_payout, settled_at = now()
  where id = p_id and result = 'pending' returning user_id into v_user;
  if not found then
    return false;
  end if;
  if p_payout > 0 then
    perform public.points_apply(v_user, p_payout, case when p_result = 'void' then 'refund' else 'win' end, 'wager-paid:' || p_id::text);
  end if;
  return true;
end;
$$;

-- ── Challenges ───────────────────────────────────────────────────────────────

create or replace function public.create_challenge(
  p_user_id uuid, p_fixture_id uuid, p_market text, p_selection text, p_label text, p_stake integer, p_opponent_stake integer
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
begin
  perform 1 from public.fixtures f where f.id = p_fixture_id and f.status = 'scheduled' and f.kickoff > now();
  if not found then
    raise exception 'Game started' using errcode = 'P0011';
  end if;
  perform public.points_apply(p_user_id, -p_stake, 'stake', 'challenge:' || v_id::text);
  insert into public.challenges (id, creator_id, fixture_id, market, selection, label, creator_stake, opponent_stake)
  values (v_id, p_user_id, p_fixture_id, p_market, p_selection, p_label, p_stake, p_opponent_stake);
  return v_id;
end;
$$;

create or replace function public.accept_challenge(p_id uuid, p_user_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.challenges%rowtype;
begin
  select * into v from public.challenges c where c.id = p_id for update;
  if not found or v.status <> 'open' then
    raise exception 'Challenge taken' using errcode = 'P0012';
  end if;
  if v.creator_id = p_user_id then
    raise exception 'Own challenge' using errcode = 'P0013';
  end if;
  perform 1 from public.fixtures f where f.id = v.fixture_id and f.status = 'scheduled' and f.kickoff > now();
  if not found then
    raise exception 'Game started' using errcode = 'P0011';
  end if;
  perform public.points_apply(p_user_id, -v.opponent_stake, 'stake', 'challenge-accept:' || p_id::text);
  update public.challenges set opponent_id = p_user_id, status = 'accepted' where id = p_id;
  return v.creator_id;
end;
$$;

-- Takes back a challenge nobody accepted. With no user, it is the worker clearing one whose game began.
create or replace function public.cancel_challenge(p_id uuid, p_user_id uuid default null)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.challenges%rowtype;
begin
  update public.challenges set status = 'cancelled', settled_at = now()
  where id = p_id and status = 'open' and (p_user_id is null or creator_id = p_user_id)
  returning * into v;
  if not found then
    return false;
  end if;
  perform public.points_apply(v.creator_id, v.creator_stake, 'refund', 'challenge-refund:' || p_id::text);
  return true;
end;
$$;

-- `won` means the creator was right. A void game returns both stakes.
create or replace function public.settle_challenge(p_id uuid, p_result text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.challenges%rowtype;
begin
  update public.challenges set status = p_result, settled_at = now()
  where id = p_id and status = 'accepted' and p_result in ('won', 'lost', 'void')
  returning * into v;
  if not found then
    return false;
  end if;
  if p_result = 'void' then
    perform public.points_apply(v.creator_id, v.creator_stake, 'refund', 'challenge-refund:' || p_id::text);
    perform public.points_apply(v.opponent_id, v.opponent_stake, 'refund', 'challenge-refund-opponent:' || p_id::text);
  else
    perform public.points_apply(case when p_result = 'won' then v.creator_id else v.opponent_id end,
      v.creator_stake + v.opponent_stake, 'win', 'challenge-paid:' || p_id::text);
  end if;
  return true;
end;
$$;

alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('channel_claimed','tipster_pick','bet_settled','room_live','mention','escrow','challenge'));

-- ── What people do with it ───────────────────────────────────────────────────

create or replace function public.points_insights(p_days integer)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with w as (select * from public.wagers where created_at > now() - make_interval(days => p_days)),
  c as (select * from public.challenges where created_at > now() - make_interval(days => p_days)),
  players as (
    select user_id, created_at from w
    union all select creator_id, created_at from c
    union all select opponent_id, created_at from c where opponent_id is not null
  ),
  legs as (select l->>'market' as market, l->>'league' as league from w, jsonb_array_elements(w.legs) l)
  select jsonb_build_object(
    'days', p_days,
    'players', (select count(distinct user_id) from players),
    'playersOnSeveralDays', (select count(*) from (
      select user_id from players group by user_id having count(distinct (created_at at time zone 'Africa/Lagos')::date) > 1) r),
    'houseBets', (select count(*) from w),
    'averageGames', (select round(avg(jsonb_array_length(legs)), 1) from w),
    'averageStake', (select round(avg(stake)) from w),
    'settledStaked', (select coalesce(sum(stake), 0) from w where result in ('won', 'lost')),
    'settledPaid', (select coalesce(sum(payout), 0) from w where result in ('won', 'lost')),
    'challenges', (select count(*) from c),
    'challengesAccepted', (select count(*) from c where opponent_id is not null),
    'markets', (select coalesce(jsonb_object_agg(market, n), '{}') from (select market, count(*) n from legs group by market) m),
    'leagues', (select coalesce(jsonb_object_agg(league, n), '{}') from (
      select league, count(*) n from legs where league is not null group by league order by count(*) desc limit 10) g)
  );
$$;

-- ── Account deletion ─────────────────────────────────────────────────────────

create or replace function public.erase_points()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Anyone already playing against them keeps their game; an open offer just goes away.
  delete from public.challenges where creator_id = new.id and status = 'open';
  delete from public.wagers where user_id = new.id;
  delete from public.points_entries where user_id = new.id;
  delete from public.points_accounts where user_id = new.id;
  return new;
end;
$$;
create trigger trg_users_deleted_points before update of deleted_at on public.users
  for each row when (new.deleted_at is not null) execute function public.erase_points();

do $$
declare
  f text;
begin
  foreach f in array array[
    'points_apply(uuid, integer, text, text)', 'points_status(uuid)', 'points_daily(uuid)',
    'place_wager(uuid, jsonb, integer, numeric)', 'settle_wager(uuid, jsonb, text, integer)',
    'create_challenge(uuid, uuid, text, text, text, integer, integer)', 'accept_challenge(uuid, uuid)',
    'cancel_challenge(uuid, uuid)', 'settle_challenge(uuid, text)', 'points_insights(integer)', 'erase_points()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
