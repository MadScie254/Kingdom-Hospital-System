-- The cloud login for the hospital PC. Statements only: nothing in the app runs this file.
-- Run it once, by the database owner, after you have read it. Before you run it, put a long random password where the placeholder is.
-- The login can read what the PC copies and take blocks of patient, invoice and cash-up numbers. It cannot change a row of any table.

create role kh_pc login password 'REPLACE-WITH-A-LONG-RANDOM-PASSWORD';
grant connect on database kingdom_hospital to kh_pc;
grant usage on schema public to kh_pc;

-- Everything the PC copies: the records, the staff accounts, the check-in tables and the check-in settings.
-- app_config also holds the mail relay token and the alert addresses. The PC can read them, but it copies only the check-in keys.
-- A table the web app adds later needs its own grant here before the PC can copy it.
grant select on
  settings, departments, doctors, nurses, staff, patients, visits, appointments, emergencies,
  prescriptions, medicines, inventory, lab_catalog, lab_orders, beds, admissions, services, invoices,
  payments, cashups, expenses, pharmacy_sales, ambulances, bookings, dental, sha_claims, holidays,
  schedules, symptoms, diagnoses, treatments, advice, documents, templates, imaging, plans, attendance,
  app_users, app_config, duty_people, duty_devices, duty_codes, duty_screens
  to kh_pc;

-- The change list: only the four columns that say which record changed, never the old and new values.
grant select (chain_pos, collection, record_id, op) on audit_changes to kh_pc;

-- Taking a block of numbers locks the table first, so no insert can pick a number inside the block. MAINTAIN gives the right to lock,
-- and no right to change a row. It needs PostgreSQL 17 or later; the cloud runs 18.7.
grant maintain on patients, invoices, cashups to kh_pc;
grant usage, update on patient_mrn_seq, invoice_no_seq, cashup_no_seq to kh_pc;

-- To take the login away again:
--   drop owned by kh_pc;
--   drop role kh_pc;
