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
