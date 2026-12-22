-- Email sign-in, atomic copy + escrow settlement, and live removal of hidden room messages.

-- ── Email identity ───────────────────────────────────────────────────────────

alter table public.users
  add column email text unique check (email is null or email = lower(email));

-- ── Server access ────────────────────────────────────────────────────────────
-- Newer Supabase projects don't always grant table access automatically, so be explicit.

grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;

-- ── Copy a pick: count, copy row and tracked bet succeed or fail together ────

create or replace function public.record_pick_copy(
  p_pick_id uuid,
  p_user_id uuid,
  p_bookie text,
  p_odds_at_copy double precision default null,
  p_stake_naira numeric default null
)
returns table(copy_count integer, bet_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pick public.picks%rowtype;
  v_bet_id uuid;
begin
  update public.picks p
    set copy_count = p.copy_count + 1
  where p.id = p_pick_id
    and p.result = 'pending'
    and p.first_kickoff > now()
  returning p.* into v_pick;

  if not found then
    raise exception 'Copy closed' using errcode = 'P0001';
  end if;

  insert into public.copies (user_id, pick_id, bookie, odds_at_copy)
  values (p_user_id, p_pick_id, p_bookie, p_odds_at_copy);

  if p_stake_naira is not null then
    insert into public.user_bets (user_id, bookie, code, legs, stake_naira, source, pick_id, first_kickoff)
    values (p_user_id, p_bookie, v_pick.code, v_pick.legs, p_stake_naira, 'copied', p_pick_id, v_pick.first_kickoff)
    returning id into v_bet_id;
  end if;

  return query select v_pick.copy_count, v_bet_id;
end;
$$;

-- ── Escrow month-end: every ledger move and the status change in one transaction ─

create or replace function public.settle_escrow(p_sub_id uuid, p_now timestamptz, p_fee_bps integer)
returns table(status text, profit double precision, amount numeric)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sub public.subscriptions%rowtype;
  v_profit double precision;
  v_amount numeric(14,2);
  v_refund numeric(14,2) := 0;
  v_fee numeric(14,2);
  v_to_tipster numeric(14,2);
  v_status text;
  v_escrow text := 'escrow:' || p_sub_id::text;
begin
  if p_fee_bps is null or p_fee_bps < 0 or p_fee_bps > 10000 then
    raise exception 'Invalid fee' using errcode = '22023';
  end if;

  -- Row lock: a second worker waits here, then finds the subscription already settled.
  select * into v_sub from public.subscriptions s where s.id = p_sub_id for update;
  if not found or v_sub.status <> 'escrow' then
    raise exception 'Escrow subscription not found' using errcode = 'P0001';
  end if;
  if v_sub.period_end > p_now then
    raise exception 'Period not finished' using errcode = 'P0003';
  end if;

  select coalesce(sum(p.profit_units), 0) into v_profit
  from public.picks p
  where p.tipster_id = v_sub.tipster_id
    and p.result in ('won', 'lost', 'void')
    and p.settled_at >= v_sub.period_start
    and p.settled_at < v_sub.period_end;

  v_amount := public.ledger_balance(v_escrow);

  if v_amount <= 0 then
    v_status := 'cancelled';
  else
    if v_profit > 0 then
      v_status := 'released';
    else
      v_status := 'partial_refund';
      v_refund := floor(v_amount * 0.5);
    end if;
    v_fee := floor((v_amount - v_refund) * p_fee_bps / 10000);
    v_to_tipster := v_amount - v_refund - v_fee;

    if v_refund > 0 then
      perform public.ledger_transfer(v_escrow, 'user:' || v_sub.subscriber_id::text, v_refund,
        'escrow-refund:' || p_sub_id::text, null, 'escrow-refund:' || p_sub_id::text);
    end if;
    if v_to_tipster > 0 then
      perform public.ledger_transfer(v_escrow, 'tipster:' || v_sub.tipster_id::text, v_to_tipster,
        'escrow-release:' || p_sub_id::text, null, 'escrow-release:' || p_sub_id::text);
    end if;
    if v_fee > 0 then
      perform public.ledger_transfer(v_escrow, 'platform:fees', v_fee,
        'escrow-fee:' || p_sub_id::text, null, 'escrow-fee:' || p_sub_id::text);
    end if;
  end if;

  update public.subscriptions s set status = v_status where s.id = p_sub_id;
  return query select v_status, v_profit, v_amount;
end;
$$;

revoke all on function public.record_pick_copy(uuid, uuid, text, double precision, numeric) from public, anon, authenticated;
revoke all on function public.settle_escrow(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.record_pick_copy(uuid, uuid, text, double precision, numeric) to service_role;
grant execute on function public.settle_escrow(uuid, timestamptz, integer) to service_role;

-- ── Hidden room messages ─────────────────────────────────────────────────────
-- Realtime applies RLS to the updated row, so clients never receive the update that hides a
-- message. Publish only its id here; the hidden text itself stays private.

create table public.room_message_removals (
  message_id uuid primary key references public.room_messages(id) on delete cascade,
  room_id uuid not null references public.rooms(id) on delete cascade,
  removed_at timestamptz not null default now()
);
create index idx_room_message_removals_room on public.room_message_removals (room_id);

create or replace function public.publish_room_message_removal()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.room_message_removals (message_id, room_id)
  values (new.id, new.room_id)
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.publish_room_message_removal() from public, anon, authenticated;
grant execute on function public.publish_room_message_removal() to service_role;

create trigger trg_room_messages_removed
  after update of hidden on public.room_messages
  for each row when (new.hidden and not old.hidden)
  execute function public.publish_room_message_removal();

alter table public.room_message_removals enable row level security;
revoke all on public.room_message_removals from anon, authenticated;
grant select on public.room_message_removals to anon, authenticated;
grant all on public.room_message_removals to service_role;

create policy "Room message removals are viewable" on public.room_message_removals
  for select
  to anon, authenticated
  using (true);

alter publication supabase_realtime add table public.room_message_removals;
