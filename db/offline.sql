-- Tables that exist only on the hospital PC. The web app's schema (db/schema.sql) does not change, and this file is never applied to the cloud.
-- Safe to run again.

-- Small facts the follower keeps: followed_pos (how far along the cloud's audit trail the PC has copied), copied_at, mode.
create table if not exists offline_state (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- The blocks of patient, invoice and cash-up numbers taken from the cloud for use while offline.
create table if not exists offline_blocks (
  seq text primary key,
  first bigint not null,
  last bigint not null,
  taken_at timestamptz not null default now()
);

-- The mode starts as "following" and the row always exists. A copy or a check reads it with a lock, and a take-over changes it, so the two can
-- never run at the same time. Modes: following (the PC copies the cloud and is read-only), offline (the PC has taken over and takes work),
-- returning (the PC is sending its offline work to the cloud and takes none).
insert into offline_state (key, value) values ('mode', 'following') on conflict (key) do nothing;

-- Entrance screens set up on the PC itself get ids from 1,000,000,000 up, so they never meet the cloud's and a copy leaves them alone.
select setval(pg_get_serial_sequence('duty_screens', 'id'), greatest(1000000000, coalesce((select max(id) from duty_screens), 0)));

-- The list "Offline changes to check": what the PC did offline that the web app did not take, with the web app's value beside it.
create table if not exists offline_review (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  dedupe text not null unique,
  kind text not null check (kind in ('field', 'gone', 'kept', 'rejected')),
  collection text not null,
  record_id text not null,
  field text,
  base jsonb,
  pc jsonb,
  cloud jsonb,
  why text not null default '',
  actor text not null,
  offline_at timestamptz,
  checked_at timestamptz,
  checked_by text,
  note text
);
