-- Match rooms people can open themselves, plus replies, taking back an agree, deleting and blocking.

alter table public.room_messages
  add column reply_to_id uuid references public.room_messages(id) on delete set null,
  add column deleted_at timestamptz;
create index idx_room_messages_reply on public.room_messages (reply_to_id) where reply_to_id is not null;

create table public.user_blocks (
  blocker_id uuid not null references public.users(id) on delete cascade,
  blocked_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index idx_user_blocks_blocked on public.user_blocks (blocked_id);
alter table public.user_blocks enable row level security;
revoke all on public.user_blocks from anon, authenticated;
grant all on public.user_blocks to service_role;

-- Agreeing can now be undone, and only counts from other people.
drop function public.room_agree_message(uuid, uuid);
create function public.room_set_agree(p_message_id uuid, p_user_id uuid, p_on boolean)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_author uuid;
  v_count integer;
begin
  select m.user_id into v_author from public.room_messages m
  where m.id = p_message_id and m.hidden = false for update;
  if not found then
    raise exception 'Message not found' using errcode = 'P0001';
  end if;
  if v_author = p_user_id then
    raise exception 'Own message' using errcode = 'P0014';
  end if;
  if p_on then
    insert into public.room_message_agrees (message_id, user_id) values (p_message_id, p_user_id) on conflict do nothing;
  else
    delete from public.room_message_agrees a where a.message_id = p_message_id and a.user_id = p_user_id;
  end if;
  select count(*)::integer into v_count from public.room_message_agrees a where a.message_id = p_message_id;
  update public.room_messages set agree_count = v_count where id = p_message_id;
  return v_count;
end;
$$;

-- What one person sees in a room: no hidden messages, nobody they blocked, nothing they reported.
create function public.room_feed(p_room_id uuid, p_viewer uuid)
returns table(
  id uuid, room_id uuid, kind text, text text, agree_count integer, created_at timestamptz,
  author text, tipster_id uuid, mine boolean, agreed boolean, reply jsonb, slip jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.room_id, m.kind, m.text, m.agree_count, m.created_at,
    coalesce(m.author_label, 'Member'),
    case when u.role = 'tipster' and u.id_verified and u.deleted_at is null then u.id end,
    m.user_id is not distinct from p_viewer,
    exists (select 1 from public.room_message_agrees a where a.message_id = m.id and a.user_id = p_viewer),
    case when m.reply_to_id is not null then
      case when r.hidden or exists (
        select 1 from public.user_blocks b where b.blocker_id = p_viewer and b.blocked_id = r.user_id
      ) then jsonb_build_object('gone', true)
      else jsonb_build_object('author', coalesce(r.author_label, 'Member'), 'text', left(coalesce(r.text, 'Shared a slip'), 120)) end
    end,
    case when p.id is not null then jsonb_build_object(
      'id', p.id, 'odds', p.total_odds, 'result', p.result, 'firstKickoff', p.first_kickoff,
      'games', jsonb_array_length(p.legs),
      -- A subscriber-only slip shows its odds and nothing about the bet until it settles.
      'locked', p.visibility <> 'public' and p.result = 'pending',
      'firstLeg', case when p.visibility = 'public' or p.result <> 'pending' then p.legs->0 end
    ) end
  from public.room_messages m
  join public.users u on u.id = m.user_id
  left join public.room_messages r on r.id = m.reply_to_id
  left join public.picks p on p.id = m.pick_id
  where m.room_id = p_room_id and m.hidden = false
    and not exists (select 1 from public.user_blocks b where b.blocker_id = p_viewer and b.blocked_id = m.user_id)
    and not exists (select 1 from public.room_message_reports x where x.message_id = m.id and x.user_id = p_viewer)
  order by m.created_at desc, m.id desc
  limit 100;
$$;

-- Open rooms, busiest conversations first, each with its latest message.
create function public.room_list(p_viewer uuid)
returns table(
  id uuid, kind text, key text, title text, closes_at timestamptz, fixture jsonb,
  last_author text, last_text text, last_at timestamptz, today bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.id, r.kind, r.key, r.title, r.closes_at,
    case when f.id is not null then jsonb_build_object('homeTeam', f.home_team, 'awayTeam', f.away_team, 'kickoff', f.kickoff, 'league', f.league) end,
    l.author, l.text, l.created_at,
    (select count(*) from public.room_messages c where c.room_id = r.id and c.hidden = false and c.created_at > now() - interval '24 hours')
  from public.rooms r
  left join public.fixtures f on r.kind = 'fixture' and f.id::text = r.key
  left join lateral (
    select coalesce(m.author_label, 'Member') as author, left(coalesce(m.text, 'Shared a slip'), 120) as text, m.created_at
    from public.room_messages m
    where m.room_id = r.id and m.hidden = false
      and not exists (select 1 from public.user_blocks b where b.blocker_id = p_viewer and b.blocked_id = m.user_id)
    order by m.created_at desc limit 1
  ) l on true
  where r.closed = false and (r.kind <> 'fixture' or (r.opens_at <= now() and r.closes_at > now()))
  order by l.created_at desc nulls last, r.title
  limit 100;
$$;

create function public.erase_blocks()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  delete from public.user_blocks where blocker_id = new.id or blocked_id = new.id;
  return new;
end;
$$;
create trigger trg_users_deleted_blocks before update of deleted_at on public.users
  for each row when (new.deleted_at is not null) execute function public.erase_blocks();

do $$
declare
  f text;
begin
  foreach f in array array[
    'room_set_agree(uuid, uuid, boolean)', 'room_feed(uuid, uuid)', 'room_list(uuid)', 'erase_blocks()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;
