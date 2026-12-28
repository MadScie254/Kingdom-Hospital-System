-- The cloud login for the hospital PC. Statements only: nothing in the app runs this file.
-- Run it once, in two parts, after you have read it. The first statement (create role) must be run by a login that may create logins: on Neon that is the
-- project's owner login (neondb_owner), and the web app's own login may not. Everything after it must be run by the owner of the tables (the web app's own
-- login), because only an owner may give rights on its tables. Before you run it, put a long random password where the placeholder is.
-- While the web app can be reached, the login only reads what the PC copies and takes blocks of patient, invoice and cash-up numbers.
-- After an outage it also sends the work done on the PC: it can add, change and remove records and write audit lines. It cannot read the audit
-- trail's old and new values, read or change anything about a staff account or a setting beyond reading it, or touch the SHA, mail and reset tables.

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

-- Sending the work done on the PC after an outage: the records themselves, and nothing else.
grant insert, update, delete on
  settings, departments, doctors, nurses, staff, patients, visits, appointments, emergencies,
  prescriptions, medicines, inventory, lab_catalog, lab_orders, beds, admissions, services, invoices,
  payments, cashups, expenses, pharmacy_sales, ambulances, bookings, dental, sha_claims, holidays,
  schedules, symptoms, diagnoses, treatments, advice, documents, templates, imaging, plans, attendance
  to kh_pc;

-- The audit trail. The web app's own triggers write an audit line for every change, and they run with the login's rights: to chain a new line
-- they read the last position and hash, and to see whether a transaction already has its line they read the transaction number. The transaction
-- number is also how the PC counts what it applied in one batch. The old and new values stay unreadable. The PC's own lines go in as new audit lines; none can be changed or removed.
grant select (chain_pos, tx, collection, record_id, op, hash) on audit_changes to kh_pc;
grant select (chain_pos, tx, hash) on audit_log to kh_pc;
grant insert on audit_log, audit_changes to kh_pc;
grant usage on audit_log_id_seq, audit_changes_id_seq to kh_pc;

-- Taking a block of numbers locks the table first, so no insert can pick a number inside the block. A login that may update a table may lock it,
-- so it needs no other right for that.
grant usage, update on patient_mrn_seq, invoice_no_seq, cashup_no_seq to kh_pc;

-- To take the login away again:
--   drop owned by kh_pc;
--   drop role kh_pc;
