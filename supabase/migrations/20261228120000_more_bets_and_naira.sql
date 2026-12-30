-- Half-time scores for the new bet types, and betting in naira from the wallet (1 point = 1 naira).
--
-- Points and naira never mix: each bet and challenge keeps the currency it was made in, so free points
-- can't turn into money. Nothing here switches naira on; the server's MONEY_PLAY_ENABLED does that.

alter table public.fixtures
  add column ht_home_goals integer check (ht_home_goals >= 0),
  add column ht_away_goals integer check (ht_away_goals >= 0),
  add constraint fixtures_half_time_both check ((ht_home_goals is null) = (ht_away_goals is null));

alter table public.wagers add column currency text not null default 'points' check (currency in ('points', 'naira'));
alter table public.challenges add column currency text not null default 'points' check (currency in ('points', 'naira'));

-- Money waiting to go to someone's bank. We keep Paystack's reference for the account, never its full number.
create table public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  amount integer not null check (amount > 0),
  recipient_code text not null,
  account_name text not null,
  bank_name text not null,
  account_last4 text not null check (length(account_last4) = 4),
  status text not null default 'pending' check (status in ('pending', 'sending', 'paid', 'refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_withdrawals_user on public.withdrawals (user_id, created_at desc);
create index idx_withdrawals_open on public.withdrawals (created_at) where status in ('pending', 'sending');
alter table public.withdrawals enable row level security;
revoke all on public.withdrawals from anon, authenticated;
grant all on public.withdrawals to service_role;

-- ── Stake limits cover naira bets ────────────────────────────────────────────

create or replace function public.weekly_staked(p_user_id uuid)
returns numeric
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce((select sum(b.stake_naira) from public.user_bets b
      where b.user_id = p_user_id and b.created_at > now() - interval '7 days'), 0)
    + greatest(0, coalesce((select sum(case e.memo when 'stake' then e.debit else -e.credit end) from public.ledger_entries e
      where e.account = 'user:' || p_user_id::text and e.memo in ('stake', 'refund') and e.created_at > now() - interval '7 days'), 0));
$$;

-- ── One way to move a stake or a payout, in either currency ──────────────────

-- Stakes and payouts pass through a platform account, so every naira has two sides. Challenge pots have
-- their own, which keeps members' money apart from what the house has won or lost.
create function public.play_apply(p_user_id uuid, p_amount integer, p_kind text, p_key text, p_currency text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user text := 'user:' || p_user_id::text;
  v_pot text := case when p_key like 'challenge%' then 'platform:challenges' else 'platform:bets' end;
  v_limit integer;
begin
  if p_currency = 'points' then
    perform public.points_apply(p_user_id, p_amount, p_kind, p_key);
    return;
  end if;
  perform 1 from public.users u where u.id = p_user_id and u.deleted_at is null for share;
  if not found then
    raise exception 'Account closed' using errcode = 'P0019';
  end if;
  if p_amount >= 0 then
    if p_amount > 0 then
      perform public.ledger_transfer(v_pot, v_user, p_amount, p_key, p_kind, p_key, true);
    end if;
    return;
  end if;
  perform 1 from public.play_limits where user_id = p_user_id and kind = 'weekly_stake' for update;
  v_limit := public.play_limit(p_user_id, 'weekly_stake');
  if v_limit is not null and public.weekly_staked(p_user_id) - p_amount > v_limit then
    raise exception 'Weekly stake limit reached' using errcode = 'P0008';
  end if;
  perform public.ledger_transfer(v_user, v_pot, -p_amount, p_key, p_kind, p_key, false);
end;
$$;

drop function public.place_wager(uuid, jsonb, integer, numeric);
create function public.place_wager(p_user_id uuid, p_legs jsonb, p_stake integer, p_odds numeric, p_currency text default 'points')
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
  perform public.play_apply(p_user_id, -p_stake, 'stake', 'wager:' || v_id::text, p_currency);
  insert into public.wagers (id, user_id, legs, stake, odds, currency) values (v_id, p_user_id, p_legs, p_stake, p_odds, p_currency);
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
  v public.wagers%rowtype;
begin
  update public.wagers set legs = p_legs, result = p_result, payout = p_payout, settled_at = now()
  where id = p_id and result = 'pending' returning * into v;
  if not found then
    return false;
  end if;
  if p_payout > 0 then
    perform public.play_apply(v.user_id, p_payout, case when p_result = 'void' then 'refund' else 'win' end, 'wager-paid:' || p_id::text, v.currency);
  end if;
  return true;
end;
$$;

drop function public.create_challenge(uuid, uuid, text, text, text, integer, integer, uuid);
create function public.create_challenge(
  p_user_id uuid, p_fixture_id uuid, p_market text, p_selection text, p_label text, p_stake integer, p_opponent_stake integer,
  p_invited_id uuid default null, p_currency text default 'points'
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
  -- Also locks the creator's balance, so the count below can't be beaten by sending several at once.
  perform public.play_apply(p_user_id, -p_stake, 'stake', 'challenge:' || v_id::text, p_currency);
  if p_invited_id is not null then
    perform 1 from public.users u where u.id = p_invited_id and u.deleted_at is null for share;
    if not found or exists (
      select 1 from public.user_blocks b where b.blocker_id = p_invited_id and b.blocked_id = p_user_id
    ) then
      raise exception 'Not available' using errcode = 'P0015';
    end if;
    if (select count(*) from public.challenges c
        where c.creator_id = p_user_id and c.invited_id = p_invited_id and c.status = 'open') >= 3 then
      raise exception 'Too many' using errcode = 'P0016';
    end if;
  end if;
  insert into public.challenges (id, creator_id, fixture_id, market, selection, label, creator_stake, opponent_stake, invited_id, currency)
  values (v_id, p_user_id, p_fixture_id, p_market, p_selection, p_label, p_stake, p_opponent_stake, p_invited_id, p_currency);
  return v_id;
end;
$$;

-- The server names the currency it is running in, so a challenge left over from before a switch can't be taken.
drop function public.accept_challenge(uuid, uuid);
create function public.accept_challenge(p_id uuid, p_user_id uuid, p_currency text default 'points')
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.challenges%rowtype;
begin
  select * into v from public.challenges c where c.id = p_id for update;
  if not found or v.status <> 'open' or v.currency <> p_currency then
    raise exception 'Challenge taken' using errcode = 'P0012';
  end if;
  if v.creator_id = p_user_id then
    raise exception 'Own challenge' using errcode = 'P0013';
  end if;
  if v.invited_id is not null and v.invited_id <> p_user_id then
    raise exception 'For someone else' using errcode = 'P0017';
  end if;
  perform 1 from public.fixtures f where f.id = v.fixture_id and f.status = 'scheduled' and f.kickoff > now();
  if not found then
    raise exception 'Game started' using errcode = 'P0011';
  end if;
  perform public.play_apply(p_user_id, -v.opponent_stake, 'stake', 'challenge-accept:' || p_id::text, v.currency);
  update public.challenges set opponent_id = p_user_id, status = 'accepted' where id = p_id;
  return v.creator_id;
end;
$$;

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
  where id = p_id and status = 'open' and (p_user_id is null or p_user_id in (creator_id, invited_id))
  returning * into v;
  if not found then
    return false;
  end if;
  perform public.play_apply(v.creator_id, v.creator_stake, 'refund', 'challenge-refund:' || p_id::text, v.currency);
  return true;
end;
$$;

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
    perform public.play_apply(v.creator_id, v.creator_stake, 'refund', 'challenge-refund:' || p_id::text, v.currency);
    perform public.play_apply(v.opponent_id, v.opponent_stake, 'refund', 'challenge-refund-opponent:' || p_id::text, v.currency);
  else
    perform public.play_apply(case when p_result = 'won' then v.creator_id else v.opponent_id end,
      v.creator_stake + v.opponent_stake, 'win', 'challenge-paid:' || p_id::text, v.currency);
  end if;
  return true;
end;
$$;

-- ── Withdrawals ──────────────────────────────────────────────────────────────

-- Takes the money out of the wallet at once, so it can't also be staked while the transfer is on its way.
create function public.request_withdrawal(
  p_user_id uuid, p_amount integer, p_recipient_code text, p_account_name text, p_bank_name text, p_account_last4 text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
begin
  perform 1 from public.users u where u.id = p_user_id and u.deleted_at is null and u.id_verified for share;
  if not found then
    raise exception 'Not verified' using errcode = 'P0020';
  end if;
  perform public.ledger_transfer('user:' || p_user_id::text, 'platform:withdrawals', p_amount,
    'withdrawal:' || v_id::text, 'withdrawal', 'withdrawal:' || v_id::text, false);
  insert into public.withdrawals (id, user_id, amount, recipient_code, account_name, bank_name, account_last4)
  values (v_id, p_user_id, p_amount, p_recipient_code, p_account_name, p_bank_name, p_account_last4);
  return v_id;
end;
$$;

-- Records how it ended. A bank can still send money back after a transfer was reported as paid.
create function public.finish_withdrawal(p_id uuid, p_status text, p_from text[])
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.withdrawals%rowtype;
  v_key text := 'withdrawal-' || p_status || ':' || p_id::text;
begin
  select * into v from public.withdrawals w where w.id = p_id for update;
  if not found or p_status not in ('paid', 'refunded') or not v.status = any (p_from) or v.status in ('refunded', p_status) then
    return false;
  end if;
  update public.withdrawals set status = p_status, updated_at = now() where id = p_id;
  if p_status = 'paid' then
    perform public.ledger_transfer('platform:withdrawals', 'platform:paystack', v.amount, v_key, 'withdrawal', v_key, true);
  else
    perform public.ledger_transfer(case v.status when 'paid' then 'platform:paystack' else 'platform:withdrawals' end,
      'user:' || v.user_id::text, v.amount, v_key, 'withdrawal returned', v_key, true);
  end if;
  return true;
end;
$$;

-- ── Account deletion waits for naira that is still in play ───────────────────

create or replace function public.erase_points()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if exists (select 1 from public.wagers w where w.user_id = new.id and w.currency = 'naira' and w.result = 'pending')
     or exists (select 1 from public.challenges c where new.id in (c.creator_id, c.opponent_id)
       and c.currency = 'naira' and c.status in ('open', 'accepted'))
     or exists (select 1 from public.withdrawals w where w.user_id = new.id and w.status in ('pending', 'sending')) then
    raise exception 'Money in play' using errcode = 'P0018';
  end if;
  -- Anyone already playing against them keeps their game; an open offer just goes away.
  delete from public.challenges where creator_id = new.id and status = 'open';
  delete from public.wagers where user_id = new.id;
  delete from public.points_entries where user_id = new.id;
  delete from public.points_accounts where user_id = new.id;
  return new;
end;
$$;

-- ── What people do with it, one currency at a time ───────────────────────────

drop function public.points_insights(integer);
create function public.points_insights(p_days integer, p_currency text default 'points')
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with w as (select * from public.wagers where created_at > now() - make_interval(days => p_days) and currency = p_currency),
  c as (select * from public.challenges where created_at > now() - make_interval(days => p_days) and currency = p_currency),
  players as (
    select user_id, created_at from w
    union all select creator_id, created_at from c
    union all select opponent_id, created_at from c where opponent_id is not null
  ),
  legs as (select l->>'market' as market, l->>'league' as league from w, jsonb_array_elements(w.legs) l)
  select jsonb_build_object(
    'days', p_days,
    'currency', p_currency,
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

do $$
declare
  f text;
begin
  foreach f in array array[
    'weekly_staked(uuid)', 'play_apply(uuid, integer, text, text, text)', 'place_wager(uuid, jsonb, integer, numeric, text)',
    'settle_wager(uuid, jsonb, text, integer)',
    'create_challenge(uuid, uuid, text, text, text, integer, integer, uuid, text)', 'accept_challenge(uuid, uuid, text)',
    'cancel_challenge(uuid, uuid)', 'settle_challenge(uuid, text)',
    'request_withdrawal(uuid, integer, text, text, text, text)', 'finish_withdrawal(uuid, text, text[])',
    'erase_points()', 'points_insights(integer, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
