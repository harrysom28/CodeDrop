-- Channel claims: hashed, expiring, single-use tokens. Opt-outs enforced by the database.

-- ── Claims ───────────────────────────────────────────────────────────────────
-- One row per person per channel, so somebody else starting a claim can't cancel yours.

create table public.channel_claims (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  unique (channel_id, user_id)
);
create index idx_channel_claims_user on public.channel_claims (user_id);

alter table public.channel_claims enable row level security;
revoke all on public.channel_claims from anon, authenticated;
grant all on public.channel_claims to service_role;

-- Starting a claim proves nothing, and tokens were stored readable.
alter table public.channels drop column claim_token, drop column claim_requested_by;

-- Links the channel to whoever holds this token. Returns null unless this call used it up.
create or replace function public.complete_channel_claim(p_username text, p_token_hash text, p_posted_at timestamptz)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_channel uuid;
  v_user uuid;
begin
  select c.id into v_channel
  from public.channels c
  where c.source = 'telegram' and c.username = p_username and c.claimed_by is null and not c.opted_out
  for update;
  if not found then
    return null;
  end if;

  -- Judged by when the line was posted, so a claim still completes if we were offline.
  update public.channel_claims k
    set used_at = now()
  where k.channel_id = v_channel and k.token_hash = p_token_hash and k.used_at is null
    and p_posted_at <= k.expires_at
    and p_posted_at >= k.created_at - interval '1 minute'
  returning k.user_id into v_user;
  if v_user is null then
    return null;
  end if;

  update public.channels set claimed_by = v_user where id = v_channel;
  delete from public.channel_claims where channel_id = v_channel and used_at is null;
  return v_user;
end;
$$;

-- ── Opt-outs ─────────────────────────────────────────────────────────────────
-- However opted_out gets set, everything we hold from the channel goes and nothing new gets in.

create or replace function public.erase_opted_out_channel()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_handle text := '@' || new.username;
  v_slips uuid[];
begin
  delete from public.channel_claims where channel_id = new.id;
  delete from public.found_codes where source = new.source and channel = v_handle;

  select coalesce(array_agg(g.spotted_slip_id), '{}') into v_slips
  from public.spotted_sightings g
  where g.source = new.source and g.channel = v_handle;
  delete from public.spotted_sightings where source = new.source and channel = v_handle;

  delete from public.spotted_slips s
  where s.id = any(v_slips)
    and not exists (select 1 from public.spotted_sightings g where g.spotted_slip_id = s.id);

  -- Slips others posted too stay, credited to the next channel and showing that channel's code.
  update public.spotted_slips s
    set bookie = n.bookie, code = n.code,
        first_sighting = jsonb_build_object('source', n.source, 'channel', n.channel, 'messageId', n.message_id,
          'url', n.url, 'postedAt', n.posted_at, 'bookie', n.bookie, 'code', n.code)
  from (
    select distinct on (g.spotted_slip_id) g.*
    from public.spotted_sightings g
    where g.spotted_slip_id = any(v_slips)
    order by g.spotted_slip_id, g.posted_at, g.id
  ) n
  where s.id = n.spotted_slip_id
    and s.first_sighting->>'source' = new.source and s.first_sighting->>'channel' = v_handle;
  return null;
end;
$$;
create trigger trg_channels_opt_out after insert or update of opted_out on public.channels
  for each row when (new.opted_out) execute function public.erase_opted_out_channel();

-- Drops rows from opted-out channels. The lock makes a simultaneous opt-out wait, then clean up.
create or replace function public.refuse_opted_out_channel()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_from jsonb := coalesce(v_row->'first_sighting', v_row);
  v_out boolean;
begin
  select c.opted_out into v_out
  from public.channels c
  where c.source = v_from->>'source' and '@' || c.username = v_from->>'channel'
  for share;
  if v_out then
    return null;
  end if;
  return new;
end;
$$;
create trigger trg_found_codes_opt_out before insert on public.found_codes
  for each row execute function public.refuse_opted_out_channel();
create trigger trg_spotted_slips_opt_out before insert on public.spotted_slips
  for each row execute function public.refuse_opted_out_channel();
create trigger trg_spotted_sightings_opt_out before insert on public.spotted_sightings
  for each row execute function public.refuse_opted_out_channel();

-- ── Account deletion, now that claims have their own table ───────────────────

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

  update public.channels set claimed_by = null where claimed_by = p_user_id;
  delete from public.channel_claims where user_id = p_user_id;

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

revoke all on function public.complete_channel_claim(text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.erase_opted_out_channel() from public, anon, authenticated;
revoke all on function public.refuse_opted_out_channel() from public, anon, authenticated;
grant execute on function public.complete_channel_claim(text, text, timestamptz) to service_role;
grant execute on function public.erase_opted_out_channel() to service_role;
grant execute on function public.refuse_opted_out_channel() to service_role;
