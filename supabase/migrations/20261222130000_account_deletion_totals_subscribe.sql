-- Account deletion, uncapped ranking totals, and single-transaction subscribing.

-- ── Account deletion ─────────────────────────────────────────────────────────
-- The users row stays as an empty shell so locked picks and ledger history keep a valid owner.
-- auth_uid is cleared by its foreign key once the server deletes the Supabase Auth user.

alter table public.users add column deleted_at timestamptz;
create index idx_users_deleted_pending_auth on public.users (deleted_at)
  where deleted_at is not null and auth_uid is not null;

create or replace function public.delete_account(p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1 from public.users u where u.id = p_user_id and u.deleted_at is null for update;
  if not found then
    return; -- already deleted
  end if;

  if public.ledger_balance('user:' || p_user_id::text) > 0
     or public.ledger_balance('tipster:' || p_user_id::text) > 0 then
    raise exception 'Wallet not empty' using errcode = 'P0006';
  end if;
  if exists (
    select 1 from public.subscriptions s
    where s.status = 'escrow' and (s.subscriber_id = p_user_id or s.tipster_id = p_user_id)
  ) then
    raise exception 'Subscription in progress' using errcode = 'P0007';
  end if;

  delete from public.follows where follower_id = p_user_id or tipster_id = p_user_id;
  delete from public.copies where user_id = p_user_id;
  delete from public.user_bets where user_id = p_user_id;
  delete from public.notifications where user_id = p_user_id;
  delete from public.spend_limits where user_id = p_user_id;
  delete from public.room_message_agrees where user_id = p_user_id;
  delete from public.room_message_reports where user_id = p_user_id;
  delete from public.room_bans where user_id = p_user_id;

  -- Blank and hide rather than delete, so open rooms are told to drop the messages.
  update public.room_messages
    set hidden = true, text = null, author_label = null, poll = null, report_count = 0
  where user_id = p_user_id;

  update public.channels
    set claimed_by = case when claimed_by = p_user_id then null else claimed_by end,
        claim_requested_by = case when claim_requested_by = p_user_id then null else claim_requested_by end,
        claim_token = case when claim_requested_by = p_user_id then null else claim_token end
  where claimed_by = p_user_id or claim_requested_by = p_user_id;

  -- Free text can identify someone; it isn't part of the pick's hash.
  update public.picks set note = null where tipster_id = p_user_id and note is not null;

  update public.users
    set email = null, phone = null, handle = null, display_name = null, role = 'user',
        id_verified = false, id_provider = null, id_provider_ref = null,
        over18_confirmed = false, main_bookie = null, favourite_bookies = '{}',
        favourite_clubs = '{}', unit_naira = default, onboarded_at = null,
        expo_push_tokens = '{}', push_prefs = default, deleted_at = now()
  where id = p_user_id;
end;
$$;

-- ── Ranking totals ───────────────────────────────────────────────────────────
-- API reads stop at 1,000 rows by default, so records are totalled here, not in the server.

create or replace function public.tipster_totals(
  p_since timestamptz default null,
  p_tipster_id uuid default null,
  p_id_verified_only boolean default false,
  p_min_settled integer default 1,
  p_prior_stake double precision default 0,
  p_limit integer default 200
)
returns table(
  tipster_id uuid, handle text, display_name text, settled bigint, staked double precision,
  profit double precision, avg_clv double precision, max_drawdown double precision
)
language sql
stable
security invoker
set search_path = ''
as $$
  with run as (
    select p.tipster_id, p.settled_at, p.id, p.stake_units, p.profit_units, p.clv,
      sum(p.profit_units) over w as running
    from public.picks p
    join public.users u on u.id = p.tipster_id
    where p.result in ('won', 'lost', 'void')
      and p.source_verified
      and (p_since is null or p.settled_at >= p_since)
      and (p_tipster_id is null or p.tipster_id = p_tipster_id)
      and (not p_id_verified_only or u.id_verified)
    window w as (partition by p.tipster_id order by p.settled_at, p.id rows unbounded preceding)
  ),
  peaks as (
    select r.*, greatest(0, max(r.running) over (
      partition by r.tipster_id order by r.settled_at, r.id rows unbounded preceding)) as peak
    from run r
  ),
  totals as (
    select k.tipster_id, count(*)::bigint as settled, sum(k.stake_units) as staked,
      sum(k.profit_units) as profit, avg(k.clv) as avg_clv, max(k.peak - k.running) as max_drawdown
    from peaks k
    group by k.tipster_id
    having count(*) >= p_min_settled
  )
  select t.tipster_id, u.handle, u.display_name, t.settled, t.staked, t.profit, t.avg_clv, t.max_drawdown
  from totals t
  join public.users u on u.id = t.tipster_id
  order by t.profit / nullif(t.staked + p_prior_stake, 0) desc nulls last, t.avg_clv desc nulls last
  limit p_limit;
$$;

create or replace function public.channel_totals(p_channel text)
returns table(settled bigint, won bigint, profit double precision, max_drawdown double precision)
language sql
stable
security invoker
set search_path = ''
as $$
  with slips as (
    select ss.id, ss.settled_at, ss.result = 'won' as is_win,
      case when ss.result = 'won' then ss.total_odds - 1 else -1 end as units
    from public.spotted_slips ss
    where ss.result in ('won', 'lost')
      and exists (
        select 1 from public.spotted_sightings si
        where si.spotted_slip_id = ss.id and si.channel = p_channel
      )
  ),
  run as (
    select s.*, sum(s.units) over (order by s.settled_at, s.id rows unbounded preceding) as running
    from slips s
  ),
  peaks as (
    select r.*, greatest(0, max(r.running) over (order by r.settled_at, r.id rows unbounded preceding)) as peak
    from run r
  )
  select count(*)::bigint, count(*) filter (where is_win)::bigint,
    coalesce(sum(units), 0)::double precision, coalesce(max(peak - running), 0)::double precision
  from peaks;
$$;

-- ── Subscribe: limit check, subscription and payment succeed or fail together ─

create or replace function public.subscribe_to_tipster(
  p_subscriber_id uuid,
  p_tipster_id uuid,
  p_amount numeric,
  p_now timestamptz default now()
)
returns setof public.subscriptions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sub public.subscriptions%rowtype;
  v_limit numeric(14,2);
  v_spent numeric(14,2);
  v_account text := 'user:' || p_subscriber_id::text;
begin
  -- Lock both people, in a fixed order, so repeat taps and account deletion wait their turn.
  perform 1 from public.users u
  where u.id in (p_subscriber_id, p_tipster_id)
  order by u.id
  for no key update;

  if not exists (select 1 from public.users u where u.id = p_subscriber_id and u.deleted_at is null) then
    raise exception 'Subscriber not found' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.users u where u.id = p_tipster_id and u.deleted_at is null and u.id_verified
  ) then
    raise exception 'Tipster cannot charge' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.subscriptions s
    where s.subscriber_id = p_subscriber_id and s.tipster_id = p_tipster_id
      and s.status in ('escrow', 'released') and s.period_end > p_now
  ) then
    raise exception 'Already subscribed' using errcode = 'P0004';
  end if;

  insert into public.spend_limits (user_id) values (p_subscriber_id) on conflict do nothing;
  update public.spend_limits
    set weekly_limit_naira = pending_limit_naira, pending_limit_naira = null, pending_limit_effective_at = null
  where user_id = p_subscriber_id
    and pending_limit_naira is not null
    and pending_limit_effective_at <= p_now;
  select weekly_limit_naira into v_limit from public.spend_limits where user_id = p_subscriber_id for update;

  select coalesce(sum(l.debit), 0) into v_spent
  from public.ledger_entries l
  where l.account = v_account
    and l.ref like 'subscribe:%'
    and l.created_at >= p_now - interval '7 days';
  if v_spent + p_amount > v_limit then
    raise exception 'Weekly spend limit reached' using errcode = 'P0005';
  end if;

  insert into public.subscriptions (subscriber_id, tipster_id, amount_naira, period_start, period_end, status)
  values (p_subscriber_id, p_tipster_id, p_amount, p_now, p_now + interval '1 month', 'escrow')
  returning * into v_sub;

  perform public.ledger_transfer(v_account, 'escrow:' || v_sub.id::text, p_amount,
    'subscribe:' || v_sub.id::text, null, 'subscribe:' || v_sub.id::text);

  return next v_sub;
end;
$$;

revoke all on function public.delete_account(uuid) from public, anon, authenticated;
revoke all on function public.tipster_totals(timestamptz, uuid, boolean, integer, double precision, integer) from public, anon, authenticated;
revoke all on function public.channel_totals(text) from public, anon, authenticated;
revoke all on function public.subscribe_to_tipster(uuid, uuid, numeric, timestamptz) from public, anon, authenticated;
grant execute on function public.delete_account(uuid) to service_role;
grant execute on function public.tipster_totals(timestamptz, uuid, boolean, integer, double precision, integer) to service_role;
grant execute on function public.channel_totals(text) to service_role;
grant execute on function public.subscribe_to_tipster(uuid, uuid, numeric, timestamptz) to service_role;
