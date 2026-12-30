-- Challenges aimed at one person, and challenges posted in a chat.

alter table public.challenges
  add column invited_id uuid references public.users(id) on delete cascade,
  add constraint challenges_invited_not_creator check (invited_id is null or invited_id <> creator_id);
create index idx_challenges_invited on public.challenges (invited_id) where invited_id is not null;

alter table public.room_messages drop constraint room_messages_kind_check;
alter table public.room_messages
  add constraint room_messages_kind_check check (kind in ('text', 'slip', 'system', 'poll', 'challenge')),
  add column challenge_id uuid references public.challenges(id) on delete set null;
create index idx_room_messages_challenge on public.room_messages (challenge_id) where challenge_id is not null;

drop function public.create_challenge(uuid, uuid, text, text, text, integer, integer);
create function public.create_challenge(
  p_user_id uuid, p_fixture_id uuid, p_market text, p_selection text, p_label text, p_stake integer, p_opponent_stake integer,
  p_invited_id uuid default null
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
  -- Also locks the creator's points, so the count below can't be beaten by sending several at once.
  perform public.points_apply(p_user_id, -p_stake, 'stake', 'challenge:' || v_id::text);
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
  insert into public.challenges (id, creator_id, fixture_id, market, selection, label, creator_stake, opponent_stake, invited_id)
  values (v_id, p_user_id, p_fixture_id, p_market, p_selection, p_label, p_stake, p_opponent_stake, p_invited_id);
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
  if v.invited_id is not null and v.invited_id <> p_user_id then
    raise exception 'For someone else' using errcode = 'P0017';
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

-- Ends a challenge nobody accepted: the creator withdrawing it, or the invited person saying no.
-- With no user, it is the worker clearing one whose game began.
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
  perform public.points_apply(v.creator_id, v.creator_stake, 'refund', 'challenge-refund:' || p_id::text);
  return true;
end;
$$;

-- Someone who deletes their account, or blocks the sender, can't answer, so the sender gets the points back.
create function public.return_unanswerable_challenges()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_table_name = 'users' then
    perform public.cancel_challenge(c.id) from public.challenges c where c.invited_id = new.id and c.status = 'open';
  else
    perform public.cancel_challenge(c.id) from public.challenges c
    where c.invited_id = new.blocker_id and c.creator_id = new.blocked_id and c.status = 'open';
  end if;
  return new;
end;
$$;
create trigger trg_users_deleted_invites after update of deleted_at on public.users
  for each row when (new.deleted_at is not null) execute function public.return_unanswerable_challenges();
create trigger trg_blocks_return_challenges after insert on public.user_blocks
  for each row execute function public.return_unanswerable_challenges();

do $$
declare
  f text;
begin
  foreach f in array array[
    'create_challenge(uuid, uuid, text, text, text, integer, integer, uuid)', 'accept_challenge(uuid, uuid)',
    'cancel_challenge(uuid, uuid)', 'return_unanswerable_challenges()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
