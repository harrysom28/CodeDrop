-- Breaks, a daily time limit, a weekly limit on tracked stakes, and counting copies of spotted codes.

alter table public.users add column break_until timestamptz;

-- One row per limit a person has set. A null value means no limit.
create table public.play_limits (
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('weekly_stake', 'daily_minutes')),
  value integer check (value >= 0),
  pending_value integer check (pending_value >= 0),
  pending_at timestamptz,
  primary key (user_id, kind)
);

create table public.play_time (
  user_id uuid not null references public.users(id) on delete cascade,
  day date not null,
  seconds integer not null default 0,
  last_seen timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.play_limits enable row level security;
alter table public.play_time enable row level security;
revoke all on public.play_limits, public.play_time from anon, authenticated;
grant all on public.play_limits, public.play_time to service_role;

-- ── Limits ───────────────────────────────────────────────────────────────────

create or replace function public.play_limit(p_user_id uuid, p_kind text)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select case when l.pending_at <= now() then l.pending_value else l.value end
  from public.play_limits l
  where l.user_id = p_user_id and l.kind = p_kind;
$$;

-- Tightening applies at once. Loosening or removing a limit waits 24 hours.
create or replace function public.set_play_limit(p_user_id uuid, p_kind text, p_value integer)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now integer;
begin
  insert into public.play_limits (user_id, kind) values (p_user_id, p_kind) on conflict do nothing;
  perform 1 from public.play_limits where user_id = p_user_id and kind = p_kind for update;
  v_now := public.play_limit(p_user_id, p_kind);

  if v_now is null or p_value <= v_now then
    update public.play_limits set value = p_value, pending_value = null, pending_at = null
    where user_id = p_user_id and kind = p_kind;
  else
    update public.play_limits set value = v_now, pending_value = p_value, pending_at = now() + interval '24 hours'
    where user_id = p_user_id and kind = p_kind;
  end if;
end;
$$;

-- A break can be made longer but never shorter.
create or replace function public.take_break(p_user_id uuid, p_days integer)
returns timestamptz
language sql
security invoker
set search_path = ''
as $$
  update public.users
    set break_until = greatest(break_until, now() + make_interval(days => p_days))
  where id = p_user_id
  returning break_until;
$$;

-- The app calls this about once a minute while it is open. Longer gaps mean it was closed.
create or replace function public.record_play_time(p_user_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.play_time as t (user_id, day)
  values (p_user_id, (now() at time zone 'Africa/Lagos')::date)
  on conflict (user_id, day) do update
    set seconds = t.seconds + case
          when now() - t.last_seen <= interval '90 seconds' then extract(epoch from now() - t.last_seen)::integer
          else 0 end,
        last_seen = now();
$$;

create or replace function public.weekly_staked(p_user_id uuid)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(b.stake_naira), 0) from public.user_bets b
  where b.user_id = p_user_id and b.created_at > now() - interval '7 days';
$$;

create or replace function public.play_status(p_user_id uuid)
returns table(
  over18 boolean, break_until timestamptz, weekly_stake integer, staked_this_week numeric,
  daily_minutes integer, seconds_today integer, day_ends timestamptz, pending jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select u.over18_confirmed,
    case when u.break_until > now() then u.break_until end,
    public.play_limit(u.id, 'weekly_stake'),
    public.weekly_staked(u.id),
    public.play_limit(u.id, 'daily_minutes'),
    coalesce((select t.seconds from public.play_time t
      where t.user_id = u.id and t.day = (now() at time zone 'Africa/Lagos')::date), 0),
    ((now() at time zone 'Africa/Lagos')::date + 1)::timestamp at time zone 'Africa/Lagos',
    coalesce((select jsonb_object_agg(l.kind, jsonb_build_object('value', l.pending_value, 'at', l.pending_at))
      from public.play_limits l where l.user_id = u.id and l.pending_at > now()), '{}')
  from public.users u
  where u.id = p_user_id;
$$;

-- Every way of tracking a bet goes through this, copies included.
create or replace function public.enforce_weekly_stake()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_limit integer;
begin
  perform 1 from public.play_limits where user_id = new.user_id and kind = 'weekly_stake' for update;
  v_limit := public.play_limit(new.user_id, 'weekly_stake');
  if v_limit is not null and public.weekly_staked(new.user_id) + new.stake_naira > v_limit then
    raise exception 'Weekly stake limit reached' using errcode = 'P0008';
  end if;
  return new;
end;
$$;
create trigger trg_user_bets_weekly_stake before insert on public.user_bets
  for each row execute function public.enforce_weekly_stake();

-- ── Copying a spotted code ───────────────────────────────────────────────────

create or replace function public.record_spotted_copy(p_slip_id uuid, p_user_id uuid)
returns table(code text, bookie text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_slip public.spotted_slips%rowtype;
begin
  select * into v_slip from public.spotted_slips s
  where s.id = p_slip_id and s.result = 'pending' and s.first_kickoff > now();
  if not found then
    raise exception 'Copy closed' using errcode = 'P0001';
  end if;
  insert into public.copies (user_id, spotted_slip_key, bookie) values (p_user_id, v_slip.slip_key, v_slip.bookie);
  return query select v_slip.code, v_slip.bookie;
end;
$$;

-- ── Account deletion covers the new data ─────────────────────────────────────

create or replace function public.erase_play_data()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from public.play_limits where user_id = new.id;
  delete from public.play_time where user_id = new.id;
  new.break_until := null;
  return new;
end;
$$;
create trigger trg_users_deleted_play_data before update of deleted_at on public.users
  for each row when (new.deleted_at is not null) execute function public.erase_play_data();

do $$
declare
  f text;
begin
  foreach f in array array[
    'play_limit(uuid, text)', 'set_play_limit(uuid, text, integer)', 'take_break(uuid, integer)',
    'record_play_time(uuid)', 'weekly_staked(uuid)', 'play_status(uuid)', 'enforce_weekly_stake()',
    'record_spotted_copy(uuid, uuid)', 'erase_play_data()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
