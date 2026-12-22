-- Edited posts replace their old codes, and credit always follows the earliest sighting.

alter table public.found_codes add column withdrawn_at timestamptz;

-- ── First-poster credit ──────────────────────────────────────────────────────
-- Codes can be decoded out of order (retries, outages), so credit is worked out from post times.

create or replace function public.credit_first_sighting()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_slip uuid := case when tg_op = 'DELETE' then old.spotted_slip_id else new.spotted_slip_id end;
  v_first public.spotted_sightings%rowtype;
begin
  select * into v_first from public.spotted_sightings g
  where g.spotted_slip_id = v_slip order by g.posted_at, g.id limit 1;
  if not found then
    delete from public.spotted_slips where id = v_slip;
    return null;
  end if;

  update public.spotted_slips s
    set first_sighting = jsonb_build_object('source', v_first.source, 'channel', v_first.channel,
      'messageId', v_first.message_id, 'url', v_first.url, 'postedAt', v_first.posted_at,
      'bookie', v_first.bookie, 'code', v_first.code)
  where s.id = v_slip
    and (s.first_sighting->>'source', s.first_sighting->>'channel', s.first_sighting->>'code')
      is distinct from (v_first.source, v_first.channel, v_first.code);

  -- Keep showing the code whose odds we hold, unless nobody posts it any more.
  update public.spotted_slips s
    set bookie = v_first.bookie, code = v_first.code
  where s.id = v_slip
    and not exists (select 1 from public.spotted_sightings g
      where g.spotted_slip_id = v_slip and g.bookie = s.bookie and g.code = s.code);
  return null;
end;
$$;
create trigger trg_spotted_sightings_credit after insert or update or delete on public.spotted_sightings
  for each row execute function public.credit_first_sighting();

-- ── Edited posts ─────────────────────────────────────────────────────────────
-- A code edited out of a post is dropped only if its games had not started by then. After kickoff
-- it stays on the channel's record, or editing would be a way to erase a loss.

create or replace function public.retire_edited_codes(
  p_source text, p_channel text, p_message_id text, p_keep text[], p_edited_at timestamptz
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  with gone as (
    delete from public.spotted_sightings g using public.spotted_slips s
    where s.id = g.spotted_slip_id
      and g.source = p_source and g.channel = p_channel and g.message_id = p_message_id
      and g.code <> all(p_keep)
      and s.result = 'pending' and s.first_kickoff > p_edited_at
    returning g.code
  )
  delete from public.found_codes f using gone
  where f.source = p_source and f.channel = p_channel and f.message_id = p_message_id and f.code = gone.code;

  -- Not decoded yet, so kickoff is unknown: the decoder makes the same decision once it knows.
  update public.found_codes
    set withdrawn_at = p_edited_at
  where source = p_source and channel = p_channel and message_id = p_message_id
    and code <> all(p_keep) and status = 'pending' and withdrawn_at is null;
end;
$$;

revoke all on function public.credit_first_sighting() from public, anon, authenticated;
revoke all on function public.retire_edited_codes(text, text, text, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.credit_first_sighting() to service_role;
grant execute on function public.retire_edited_codes(text, text, text, text[], timestamptz) to service_role;
