-- Every code found in a public post is saved here before it is decoded, so a decoder outage or a
-- restart never loses one. The listener writes rows; the worker decodes them.

create table public.found_codes (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('telegram', 'x')),
  channel text not null,
  message_id text not null,
  url text,
  posted_at timestamptz not null,
  code text not null,
  bookie text not null check (bookie in ('sportybet','bet9ja','betking','msport','betway','1xbet','22bet','unknown')),
  status text not null default 'pending'
    check (status in ('pending', 'new', 'duplicate', 'late', 'not_found', 'unreadable', 'expired')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A channel reposting its own code is the same find.
  unique (source, channel, code)
);
create index idx_found_codes_due on public.found_codes (next_attempt_at) where status = 'pending';
create index idx_found_codes_created on public.found_codes (created_at);

create trigger trg_found_codes_updated_at before update on public.found_codes
  for each row execute function public.set_updated_at();

alter table public.found_codes enable row level security;
revoke all on public.found_codes from anon, authenticated;
grant all on public.found_codes to service_role;

-- Newest post already swept for codes. After downtime the listener reads on from here.
alter table public.channels add column last_message_id bigint;
