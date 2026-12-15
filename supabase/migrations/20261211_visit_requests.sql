-- "Ask Jhon" (owner, Dec 11): every appointment is confirmed with the team before the client.
-- Residential installs go to Jhon (jhon@mechanicalenterprise.com); service/repair calls go to Ana.
-- The caller sends the lead card, scope and 3 client times; the reviewer confirms one, asks a
-- question or suggests other times; "Visit booked" needs a confirmed request.
-- Needs 20261211_callers_list_checks.sql (service_area_zips) first.

create table if not exists public.visit_requests (
  id bigint generated always as identity primary key,
  assignment_id bigint not null references public.team_assignments(id) on delete cascade,
  person text not null,                       -- caller (team_people.id)
  route_to text not null check (route_to in ('jhon', 'ana')),
  kind text not null check (kind in ('install', 'service')),
  label text, phone text, email text, crm_type text, crm_id bigint,
  zip text not null, miles numeric(5,1),
  system text, system_age text, scope text not null, address text not null,
  times jsonb not null,                       -- [{ "date": "2026-12-14", "hour": 10, "label": "Mon, Dec 14, 10:00 AM" }] x3
  caller_note text,
  status text not null default 'waiting' check (status in ('waiting', 'answered', 'confirmed', 'cancelled')),
  confirmed_date date, confirmed_hour int, confirmed_label text,
  crm_appointment_id bigint,                 -- CRM appointments.id once booked (calendar)
  token_hash text not null unique,            -- sha256 of the reviewer's private link token
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists visit_requests_assignment_idx on public.visit_requests (assignment_id);
create index if not exists visit_requests_person_idx on public.visit_requests (person, created_at desc);
alter table public.visit_requests enable row level security;
comment on table public.visit_requests is 'Ask Jhon: caller asks the team to confirm a visit time before booking. Read/written only through the team-hub edge function.';

create table if not exists public.visit_request_messages (
  id bigint generated always as identity primary key,
  request_id bigint not null references public.visit_requests(id) on delete cascade,
  who text not null check (who in ('caller', 'jhon', 'ana')),
  name text not null,
  body text not null,
  at timestamptz not null default now()
);
create index if not exists visit_request_messages_req_idx on public.visit_request_messages (request_id, at);
alter table public.visit_request_messages enable row level security;
