# Kingdom Faith Based Hospital System

Hospital management system for Kingdom Faith Based Hospital, Webuye. Next.js 16, React 19, TypeScript, Tailwind CSS 4, Manrope (bundled locally).

| Area | Pages |
| --- | --- |
| Overview | Dashboard with collections, ward occupancy, laboratory pipeline, alerts |
| Clinical | Emergency, departments, doctors, patients (register, chart, payments, cases, catalogues, documents), appointments with calendar, prescriptions, dental with odontogram, clinical tools |
| Diagnostics and wards | Laboratory worklist, result entry with reference ranges, analysis, printable report; bed board, admissions; ambulance |
| Pharmacy and stores | Pharmacy dashboard, point of sale, medicines, inventory |
| Finance | Invoice builder and document, payments, a daily cash-up for each cashier, expenses, SHA claims, reports with an ageing report of unpaid invoices and Excel downloads |
| Administration | Staff accounts, human resources, communications, audit trail, settings |

Connected workflows: an invoice creates its lab requests, discharge creates the inpatient invoice, a pharmacy sale reduces stock. SHA claims are not made from invoices: they start from a real SHA visit (see SHA and the DHA Health Information Exchange).

## How it runs

* **App:** Next.js on Cloudflare Workers through the OpenNext adapter, and on Vercel from the same code. Run staff check in from the Vercel address.
* **Data:** Neon Postgres, database `kingdom_hospital`, role `kingdom_app`. Each record type is a table of JSON documents (`db/schema.sql`). Numbers that must never repeat (patient record numbers, invoice numbers, SHA claim numbers), one active admission per bed and patient, and non negative stock are enforced by the database.
* **Sign in:** staff accounts in `app_users`, passwords hashed with bcrypt inside Postgres, signed 12 hour session cookie. In 15 minutes, five wrong passwords lock one account for the place they came from, thirty from one place stop that place, and fifty on one account lock it everywhere (`lib/server/login-limits.ts`). A password reset by email unlocks. Accounts made by an administrator start with a temporary password that must be replaced at first sign in.
* **API:** `/api/data` loads everything for the signed in user, `/api/records/*` creates, updates and deletes, `/api/actions/*` runs workflows that need several changes at once (invoice, payment, admit, transfer, discharge, pharmacy sale), `/api/hie/*` talks to SHA. Invoices, payments and SHA claims can only change through those workflows. Every change is written to `audit_log` with the user's email, in the same transaction as the change, and `/api/audit` reads it back for the Audit trail screen.

## Public homepage

`/` is the hospital's public page: what it does, where it is, how to call, and two ways into the portal, Hospital staff (`/login?as=staff`) and Administrator (`/login?as=admin`). The administrator door signs any other account straight back out and says which door to use. The page is prerendered, reads no database and costs no CPU per visit. A browser that holds a valid session sees Open portal instead of the doors, found with `GET /api/session`, which reads the cookie only and answers `{ signedIn, role }`.

* **Words and facts.** The phone number, email, address, hours, the two doors and the menu are in `lib/site.ts`. Every other sentence is in `lib/site-content.ts`. `tests/site-copy.test.ts` checks all of it: no dashes or emojis, no prices, outcome claims or "best", and any phone number or email must be the one in `lib/site.ts`. To change the phone number, change it there and in Settings.
* **Look.** Clinical white with a sky wash, a floating pill header, the hospital's photo framed as an iris with the seven services in orbit round it, and a dark services panel that turns as the page is scrolled. The page body is `components/site/home-page.tsx` and its styles are `app/home.css`, all under `.home`. The website and the portal share one typeface, Manrope (`public/fonts`, with its license), and the colours in `app/globals.css`. Photos are WebP files under 120 KB in `public/images/home`. All the photos are the hospital's own, so the page carries no photo credit. One of them, `building.webp` (and the share image `og.jpg` cut from it), is a retouched copy: the bare red soil in front of the building was recoloured to a lawn and a gravel drive, using grass and gravel from the grounds photo, so it matches how the grounds look now. The building itself is untouched. Replace it with a fresh photo when you have one; the original is in git history. If you ever add a photo from somewhere else, check its license and credit it in the footer.
* **Motion.** One easing and three durations, all removed by `prefers-reduced-motion`. On a screen at least 992 by 640 pixels the services panel holds still and moves through the groups as you scroll (`components/site/scroll-showcase.tsx`); elsewhere it is a plain list that opens on a tap. With JavaScript off every section is visible, because the scroll reveal only hides things once the `js` class is on the page.
* **Between the site and the portal.** The logo inside the portal goes to `/dashboard` for every role. The sidebar has Back to website, the account menu has Hospital website and the dashboard header has a Hospital website button. The logo on sign in, request access, forgot password and reset goes to `/`. The portal's data is not loaded on `/`.
* **Search.** `app/page.tsx` sets the title, description, share card and Hospital structured data. `robots.txt` blocks `/api/`, `/dashboard` and `/settings`, and `sitemap.xml` lists `/`. The prerendered page uses `FALLBACK_ORIGIN` in `lib/site.ts` for its canonical address. Keep it equal to `APP_ORIGIN` in `wrangler.jsonc`; a test fails if they differ.

## Finding things in the portal

Ctrl+K (Cmd+K on a Mac), or the search field in the header, finds a patient by name, file number or phone, and jumps to any screen or common task. It offers only what the signed-in role can open (`lib/palette.ts`, tested in `tests/palette.test.ts`).

## Staff, roles and departments

Anyone can ask for access at `/signup` with their own email, position, licence number and departments. They do not choose a password. The request stays pending and the person cannot sign in. The administrator opens **Staff accounts**, confirms the role, adjusts the departments and approves or declines. On approval the system makes a temporary password and emails it to the person, who signs in with it and must choose their own straight away. A declined person is told by email. The bell and the dashboard show how many requests are waiting. Public signup is limited to five requests an hour per connection, and the administrator's approval is the safeguard.

Roles: `admin`, `doctor`, `nurse`, `lab`, `pharmacy`, `reception`, `accounts`, `staff`. Access follows the role, not the department. `lib/access.ts` lists which screens, record types and workflows each role may use, and Staff accounts shows the same rules as a table. The server enforces it: a role is never sent the records it may not read, and its writes are refused. The screens and the phone tab bar hide what a role cannot use. Changing a role or switching an account off takes effect on that person's next action. Sessions also carry a version (`app_users.session_version`). Changing a password, a reset by email link, an administrator sending a new password, switching an account off or changing its role raises the version and ends every sign in that account already has, so a stolen cookie stops working. The browser that changed its own password stays signed in. Roles other than administrator, accounts and front desk are sent only the hospital's name, address, contact details, registration and footer from Settings, never the KRA PIN, Paybill, bank details or SHA codes.

| Role | Can use |
| --- | --- |
| Administrator | Everything, including staff accounts, the audit trail, settings and email |
| Doctor, nurse | Patients, consultations, appointments, emergency, dental, laboratory requests, wards, prescriptions (doctors write them). They can check a patient's SHA cover from the patient record. No invoices, payments, expenses or SHA claims |
| Front desk | Registering patients, appointments, admissions desk, invoices, recording payments, closing their own daily cash-up, SHA claims. No clinical notes |
| Accounts | Invoices, payments, daily cash-ups (close their own, approve other people's), expenses, SHA claims, reports, and the money part of the audit trail. No patient clinical records |
| Laboratory | Laboratory worklist, results and test catalogue |
| Pharmacy | Medicines, point of sale, prescriptions, inventory |
| General staff | Sign in only |

## Reports, ageing and Excel

Reports (administrator and accounts) has a financial summary, an ageing report, collections, expenses, doctor revenue and daily activity for any date range.

* **Ageing** lists every invoice that is not a draft and not paid in full, grouped by how long it is past its due date: not yet due, 1 to 30, 31 to 60, 61 to 90 and over 90 days. It is always as at today (Nairobi time), whatever dates are set on the other tabs, and it counts from the due date, not the invoice date. An invoice due today is not late. The total is the dashboard's Outstanding balances and "past due" is the rule the billing screen uses, so the three screens agree. An invoice with no due date is counted from its issue date, and one whose patient record is missing shows as Unknown patient rather than dropping out.
* **Excel.** Download Excel on the report tabs gives one workbook: summary, income by service area, expenses by category, every expense, collections by method, a payments ledger for matching against M Pesa and bank statements (with the cashier who took each payment), doctor revenue, daily activity and both ageing sheets. On the Ageing tab it gives just the two ageing sheets. Money is stored as numbers and dates as dates, so Excel can sum, sort and filter them, and text is never turned into a formula. The file is built in the browser from the records the signed in role may already read, so there is no new server route and no new access: a role that cannot read consultations or lab requests does not get those columns.
* **Code.** `lib/ageing.ts` and `lib/reports.ts` are plain functions that the screen and the workbook both use, so they cannot disagree. `lib/xlsx.ts` writes the .xlsx file itself with no library, which added about 17 KiB to the compressed Worker for the whole feature. Its tests unzip the output, check every CRC and parse every XML part.
* **Label change.** The Income by service area column that used to be called Collected is now Paid so far. It is what has been paid on those invoices, which is not always the cash received in the date range (the Collected card and the Payments sheet are that).

## Daily cash-up

At the end of a shift a cashier opens **Billing, Cash-up**, counts the cash in the drawer and closes their takings. The hospital can then say, for any day, what was collected, by whom, for what and who has not yet cashed up.

* **What the cashier sees.** Every payment recorded under their name since their last cash-up: the cash that should be in the drawer, and the other methods (M Pesa, card, SHA, insurance) listed beside it. Only cash goes in the drawer, so only cash is counted. A payment with no method shows as Other. The cashier types the cash counted and sees at once whether it is balanced, short or over. Any difference, even one cent, needs a note saying why, and the server refuses a close without one. The cash-up then has a number (CU0001, CU0002 and so on), lists exactly the payments it closed, and prints on A4 with lines for the cashier and a supervisor to sign.
* **Who approves.** Administrator and accounts see every cash-up, approve them, see who still has takings that are not cashed up (the cashier who has waited longest first, in amber from the second day and red from the third) and can download an Excel workbook of cash-ups, the payments in each, and what is not cashed up. Nobody approves their own cash-up, and a cash-up is approved once. Front desk staff see only their own cash-ups, and the server sends them no one else's.
* **What counts.** Payments recorded at the billing desk since cash-ups were introduced carry the cashier's name: Record payment, and the deposit taken when an invoice is made. Payments from before that have no cashier on them, belong to nobody and are never part of a cash-up. Pharmacy point of sale sales are not billing desk payments and are not included. There is no opening float, no payout from the drawer and no count by note and coin in this version.
* **How it stays honest.** Closing is one database statement: it locks the cashier's open payments, adds them up, writes the cash-up, marks exactly those payments and writes the audit entry, so a payment cannot be counted twice or slip in between the total and the mark, and two closes at the same moment cannot take the same payment. If anything is refused, nothing is marked. A cash-up that fails after its number was drawn can leave a gap in the numbers. The Payments sheet of the Reports Excel download also shows who received each payment. The rules are in `lib/cashup.ts`, the workflows in `lib/server/actions.ts`, and `lib/access.ts` says who may close and who may approve.
* **Before deploying.** This adds the `cashups` table and the `cashup_no_seq` sequence to `db/schema.sql`. Run `npm run db:apply` first, then deploy, or every screen that loads data stops working until the schema catches up.

## Staff check in

Staff check in and out with their own phone by scanning the code on a screen at the entrance. The phone says who you are. The code on the screen says you are there.

* **The entrance screen** (`/watch`) is a 24 hour watch of who is on duty, ring by ring for each area, with a red ring for an area that is open and has nobody in. It shows a QR code that changes every 30 seconds. An administrator opens it on the device at the entrance and presses Use this screen at the entrance, which signs the administrator out of that device.
* **The first time.** An administrator adds the person under **Human resources, Check in** (`/hr/duty`) with a four digit staff number (the next free one is filled in). The person scans the entrance code and types that number. They are checked in at once, and HR approves the phone afterwards.
* **Each day.** Scan to check in: nothing to press, and a check in made by mistake can be undone for ten minutes. At the end of the shift, scan again, add a note for the next shift if there is one, and tap Check out. A scan within an hour of checking out shows a button instead of checking in again.
* **Slow internet.** A scanned code works for five minutes, and it is read before the page downloads. The arrival time is when the phone scanned.
* **Without a phone.** The staff number on the entrance screen, then hold the button. HR confirms each such entry.
* **What HR confirms.** New phones, and every entry made on the entrance screen, under **To confirm**. Removing a phone HR does not recognise also removes what it recorded. A second phone for the same number records nothing until HR approves it, which replaces the first.
* **Proof of presence.** On the hospital Wi Fi (the same connection as the entrance screen) a scan passes at once. On mobile data the phone shares its location and must be within 200 metres of the entrance. The location is checked and not stored. An administrator sets the spot once: stand at the entrance, sign in on the phone, open `/in` and press Set this spot as the hospital. Until then only the hospital Wi Fi passes. HR can switch the whole rule off if honest check ins are refused.
* **What this does not stop.** Anyone at the entrance can type another person's staff number, and a determined person can fake a location. HR confirming is the check on the first, so a new phone or an entry that looks wrong should be asked about.
* **Records.** Shifts are rows in the attendance records, so they show under **Human resources, Attendance** and every change is in the audit trail. More than 10 minutes after the start of the shift is marked Late, and leaving more than 10 minutes before the end is marked Left early. A shift still open after 16 hours was never checked out of: it stops counting as on duty.
* **Settings in code.** Shift hours, areas and the hours each area is open, the five minutes, the hour and the 200 metres are in `lib/duty/rules.ts`. The area hours are assumptions, so correct them for the hospital.
* **Hosting.** On Vercel the screen reacts to a phone within seconds, through a signal its servers share without asking the database, which is left to sleep between check ins. The Cloudflare copy has no shared signal, so its screen can take up to half an hour to show a check in made on a phone.
* **Before deploying a change to the tables.** Run `npm run db:apply` first, then deploy.

## Audit trail

**Administration, Audit trail** answers who did what, when, and what a record held before and after.

* **What goes in.** Every change to a record or a staff account, with the values before and after. Triggers in the database write these to `audit_changes`, so a change made by any code, or by hand, is caught. The password and its hash are never copied, only that the password was changed. A value over 20,000 characters (a scanned file, say) is kept as its length and fingerprint. `audit_log` holds one line per action in plain words, written in the same transaction as the change.
* **Reads and sign-ins.** Signing in (also failed, refused and locked-out tries, with the network address) and out, loading records (once an hour per person), opening a patient's file, summary, claim, invoice, lab report or prescription (once in 10 minutes per person, patient and screen), downloading a file, and backing up, restoring, clearing or seeding the database.
* **Tamper resistance.** Neither table accepts an update, delete or truncate, and every line is sealed with a hash that includes the line before it, so a line that is changed, or taken out of the middle, no longer matches. The administrator's **Check the trail** button re-reads every seal and names the first that fails.
* **Kept.** Nothing deletes the trail: not the app, not `npm run db:clear`, not a restore. The nightly backup copies the new lines into Cloudflare KV under `trail/`, where they do not expire. The database and KV both grow with it (see Free plan limits to know).
* **Who sees what.** The administrator sees every entry. Accounts sees only the money entries (invoices, payments, cash-ups, expenses, the service price list, pharmacy sales and SHA claims) and only the money records' values, even where one step changed other records too. The server decides this, not the screen: `GET /api/audit` answers only those two roles. The integrity check is for the administrator. The trail is not part of `/api/data`.
* **The screen.** Entries run newest first, grouped by day, with who, what, which record and the Nairobi time. **What changed** opens the old and new values. It opens on the last 7 days and can be narrowed by dates, area, a person (click their name), or a search over name, email, invoice number, action and network address. **Download Excel** gives what is on screen, the newest 5,000 at most, and says so when there were more.
* **What it does not do.** Someone holding the database password can switch the triggers off: giving the app its own database login without that right would close this. A chain cannot show that its newest lines were removed: compare with the copy in KV. The app loads all the records a role may see at once, so an opened file is reported by the screen that shows it; someone calling the data address directly leaves only the loading line. There is no break-glass (emergency access) yet, because it needs two-step sign-in first, no sign-off for the quarterly review, and the long-term copy is still in the same Cloudflare account as the app.
* **Code.** `db/schema.sql` (end of file) has the tables, seals and triggers. `lib/audit-trail.ts` has the wording and the Excel sheet, `lib/server/audit-events.ts` the reads and sign-ins, `lib/server/audit-verify.ts` the integrity check, `lib/server/audit-read.ts` the screen's query, and `lib/server/trail-archive.ts` the copy and what a restore adds back. `PGTEST_DB=<a disposable local database> npm test` also runs the database tests.
* **Before deploying.** Run `npm run db:apply` first, then deploy. It adds columns and the `audit_changes` table, seals the lines already there, and adds triggers to every record table. Deployed the other way round, the audit screen and the nightly backup fail and sign-ins go unrecorded until the schema is applied.

## Email

Email goes out through a small Google Apps Script web app that belongs to the hospital Gmail account, so it is free and needs no domain. Settings, Email has the steps, a script to copy and an access code generator. The relay address, the access code and the alert addresses are stored in the `app_config` table, never in the code or in Worker secrets. The access code is never sent back to the browser.

* Alerts go to the alert addresses (or to every administrator when none are set): a new access request, and a failed nightly backup.
* The person you approve, or an account you add, receives a temporary password. If email is not set up or the relay fails, the administrator is shown the password once so it can be passed on by hand.
* `/forgot` emails a one hour reset link. A link works once, the token is stored hashed, and the answer is the same whether or not the account exists. At most 3 links an hour per account.
* Every message is listed in Settings, Email with its result. The log never holds message text, so temporary passwords are not kept.

Only `https://script.google.com/macros/s/.../exec` addresses are accepted. Set `APP_ORIGIN` to pin the address used in email links (`wrangler.jsonc` does this for the hosted site). Free Gmail allows about 100 recipients a day through Apps Script.

## SHA and the DHA Health Information Exchange

The SHA screen is a client of the Digital Health Agency (DHA) Health Information Exchange middleware, documented at https://hie-docs.dha.go.ke/. Nothing on it is typed in by hand: eligibility, consent, visits, preauthorisations and every claim status come from SHA's answers (and from its status callbacks). There are no buttons that mark a claim approved or paid.

What it covers, in the order the DHA integration team checks in the UAT demo:

| UAT scenario | Where in the system |
| --- | --- |
| Client registry lookup by SHA number (Client Registry ID), National ID and the other ID types, then eligibility with each scheme and the reason and fix when cover is not active | SHA, Eligibility and new visit. Also Check SHA cover on a patient record, for doctors and nurses |
| Benefits, sub benefits and interventions with the SHA tariff for the hospital's level, and the preauthorisation each one needs | The service step of a new visit |
| PHC Fund capitation visit; add, retire, restore and switch services | New visit, then the claim page |
| SHIF outpatient and inpatient visits, paid per service or per day | New visit, then the claim page |
| Consent by one time code (contacts, send code, enter code), also for the discharge | Wherever consent is needed |
| Normal preauthorisation, and the surgical, oncology, renal, imaging and optical forms, resend doctor request, cancel | Claim page, Preauthorisation |
| Planned (elective) services: consent first, preauthorisation, start the visit on the day on the same claim | New visit, then the claim page |
| Billing with ICD-11 diagnoses and documents, price checked against the tariff, billing closed until a preauthorisation is approved | Claim page, Billing |
| Submit an outpatient or capitation claim, discharge an inpatient (which sends it), close a claim without billing | Claim page |
| ECCIF emergency claims, patient identified or not, approved protocols, treating doctor, 24 hour clock, identify later | SHA, Emergency |
| Facility registry (MFL and FR code), health worker register, client registry ID kept on the patient | Settings, Doctors, Patients |

How it is built:

* `lib/hie` is a plain TypeScript client with no framework imports: OAuth client credentials token with caching and refresh, the facility headers `X-Facility-Id` and `X-Facility-Id-Type`, retries with back off for reads and rate limits (never for a write whose outcome is unclear), and one error type that carries SHA's own message (plain `{ "error": ... }` bodies and FHIR OperationOutcome). `lib/hie/rules.ts` decides which flow a service belongs to from the flags SHA returns.
* `lib/server/hie` holds the actions and `app/api/hie/[action]` is the single route. The route checks the role first (`HIE_ROLES` in `lib/access.ts`).
* `app/api/hie/callback/[secret]` receives SHA's status updates.
* `components/sha` and `app/(app)/sha` are the screens.

Credentials and tokens:

* The client id, client secret and address are read only from Worker secrets (`DHA_CLIENT_ID`, `DHA_CLIENT_SECRET`, `DHA_BASE_URL`). They are never stored in the database or sent to the browser.
* SHA's consent token for each visit is kept in `hie_consents`, a table no screen reads. The browser only ever sees the claim's own id.
* `hie_log` keeps one row per request to SHA (who, path, answer code, time) as evidence for certification. It never keeps query values, names, ID numbers, one time codes or tokens. Settings, SHA connection shows the latest rows.
* SHA has already acted when these audit rows are written, so a failed write never fails the step. It is tried twice. If it still fails the person sees a warning that the audit record was not saved, the Worker log gets a `hie audit write failed` line, and the alert addresses get an email (at most one every 30 minutes).

Setting it up:

1. Register the hospital and this system at https://developer.dha.go.ke/register and ask for UAT credentials. Book the UAT demo with the DHA integration team when the checks below pass.
2. Add the tables: `npm run db:apply`. It creates `hie_consents`, `hie_log` and `hie_events` and is safe to run again.
3. Store the credentials as Worker secrets, then deploy:

```bash
npx wrangler secret put DHA_BASE_URL
```

```bash
npx wrangler secret put DHA_CLIENT_ID
```

```bash
npx wrangler secret put DHA_CLIENT_SECRET
```

4. In Settings, SHA connection enter the MFL code (112007 for Kingdom Faith Based Hospital), press Fill from SHA registry to get the FR code and facility level, press Save settings, then Test connection. Every step must pass.
5. On Doctors, give each doctor the registration number and regulator exactly as on the register. An administrator can check one against the SHA register with the badge button on the row.
6. Optional settings, all secrets or variables on the worker: `DHA_FACILITY_HEADERS=off` if DHA issues credentials that already carry the facility, `DHA_ICD11_SOURCE` (the ICD-11 source id in the DHA terminology service, which turns on ICD-11 name search; codes can always be typed), `DHA_TERMINOLOGY_OWNER` and `DHA_INTERVENTIONS_SOURCE` (default `ORG-00002` and `BenefitsAndInterventions`).
7. Status updates: set `DHA_CALLBACK_SECRET` to a long random string and ask DHA to register `https://YOUR-ADDRESS/api/hie/callback/THE-SECRET` for claim, preauthorisation and authorization events. Duplicates are ignored. Without it, press Refresh from SHA on a claim to read its latest state.

Testing without DHA:

```bash
npm run mock:hie
```

starts a local stand in for the UAT API on port 4600. Run the app with `DHA_BASE_URL=http://localhost:4600/api/v1`, `DHA_CLIENT_ID=mock-client`, `DHA_CLIENT_SECRET=mock-secret` and facility `FID-112007`. In the mock National ID 33333333 is an eligible member, 44444444 owes contributions, the visit code is 123456 and the discharge code is 654321. Preauthorisations are approved on the second check and claims move through review, approved and paid as you refresh. `npm test` runs the client against a faked network.

What is not covered yet: consent by fingerprint (a facility that SHA marks as biometrics enforced cannot start visits here), resubmitting a claim that SHA sent back, and the FHIR eClaims bundles (the REST middleware is used instead). ICD-11 codes are never worked out from ICD-10. They are typed, searched in the terminology service when `DHA_ICD11_SOURCE` is set, or taken from the hospital's own diagnosis list, where a code is saved once a search result matches a diagnosis name exactly.

## Security headers

Every response from the Worker, pages, API answers and static files, carries HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`, a referrer policy, a permissions policy that switches off the camera, microphone and location, and cross origin opener and resource policies. They are added in the Worker entry that `scripts/cf-build.mjs` writes, from `lib/security-headers.ts`, so they cannot be missed by a route. On Vercel the same headers come from `next.config.ts`.

A Content Security Policy is sent in two parts. The enforced part only has directives that cannot break the app (no framing, no plugins, base and form targets limited to this site). The full policy (`default-src 'self'`, so nothing loads from or sends data to another site) is sent as `Content-Security-Policy-Report-Only`, and browsers post violations to `/api/csp-report`, which writes one short line each to the Worker log (at most 30 a minute, page path and blocked origin only). After a normal week of use with no lines, move the full policy to the enforcing header in `lib/security-headers.ts`.

## Offline hospital PC

A second build of the same app, for one always-on Windows PC in the hospital, so the hospital can keep working when the internet is down. The web app (the online hospital system) is not changed by it. The design is in `docs/superpowers/specs/2026-12-28-offline-backup-design.md`.

What is built (stages 1 to 4):

- **Runs on a PC.** `npm run pc:build` makes the PC build (`NEXT_PUBLIC_KH_OFFLINE_PC=1`). It talks to the PC's own PostgreSQL through `DATABASE_URL` (node-postgres, not the Neon driver) and sets its cookies without `Secure`, because the PC serves plain http on the hospital's network. The web build never contains that code.
- **SHA is left out.** On the PC the SHA screens and calls answer "SHA will soon be available on the offline hospital system" and point to the web app. Billing and everything else stay.
- **Follows the cloud, read-only.** While the cloud can be reached the PC copies it and refuses every write except sign in and out and the log of who opened a record (which writes only the PC's own audit log), with a banner: "The internet is working. Use the online hospital system (the web app)."
- **Reserved numbers.** The PC takes a block of patient, invoice and cash-up numbers from the cloud and keeps it, so offline work never reuses a number. When a block runs out the screen says so in plain words and the rest of the work goes on.
- **Works offline and sends the work back.** When the web app has not answered for 2 minutes the PC takes over by itself (or an administrator presses "Work offline now" and gives their password): everyone signs in with the same email and password and works on the PC as in the web app, except SHA. Every hour it saves a file of the work. When the web app is back (two good looks 30 seconds apart; an outage started by hand ends only when an administrator says so) the PC stops taking work, sends it and goes back to following.
- **Installs on one Windows PC.** One installer sets up the database, the app, the engine, a setup page for the cloud login and a staff guide, and everything starts with the PC. See "Installing on the hospital PC" below.

### The three modes

| Mode | When | What the PC refuses |
| --- | --- | --- |
| following | the web app answers | every write except sign in and out and the log of who opened a record; the banner says to use the web app |
| offline | the web app is gone, or an administrator started it | what cannot be sent back safely: staff accounts and passwords (creating or changing one, signing up, resetting), e-mail and the check-in administration. SHA answers "will soon be available" in every mode. Everything else works, with numbers from the reserved blocks |
| returning | the PC is sending its offline work | every write; the banner says to wait, normally for about a minute |

The PC keeps its own audit trail while offline. The ids of records made offline start at 1,000,000,000, so they can never meet one the web app makes.

The PC looks at the web app's robots page every 30 seconds. That page never touches the cloud database, so looking does not keep the database awake (and paid for). The price is that a web app that still answers while its database is down is noticed only at the next copy, up to 15 minutes later by day and up to 2 hours later at night; an administrator can press "Work offline now" at once.

### Sending the work back

The work is read from the PC's own change list and sent in batches of 100 records, each batch one transaction, and marked as sent only after it committed, so a cut connection carries on from the last batch. Each record is compared field by field with what the cloud holds now: a field nobody else changed goes in, and every cloud change is attributed to the person who made it, with "(offline on the hospital PC, <time>)". **The web app wins:** when a field was changed in both places, a record was removed in the web app, or the web app refused a record (a bed taken by someone else), the web app's version is kept and the PC's version goes to **Offline changes to check** on the administration page, with both versions and who made it. A deletion is made only when the record is unchanged in the web app. If the PC takes more record changes while it is sending, it goes round again (up to three times). Then it copies the web app down once more and returns to following. If the web app fails half way, the PC goes back to taking work, says so on the administration page and tries again after 5 minutes (an outage started by hand waits for the administrator to press the button again).

### The administration page

Administrators see **Offline system** in the menu on the PC (the web app has no such page): the mode and since when, the time of the last copy, how many patient, invoice and cash-up numbers are left, the last hourly file, a second folder for that file, **Work offline now**, **Send offline work and go back online**, and the list **Offline changes to check** (write a note and press "Mark as checked" when the change has been looked at or re-entered in the web app).

### The hourly file, and sending a file by hand

While offline the PC saves `offline-changes-YYYYMMDD-HHmm.json` (Nairobi time) every hour into `KH_OFFLINE_DIR` (default `./offline-changes`) and into the second folder set on the administration page, for example a USB stick, keeping the newest three in each. The file holds patient records: keep both folders where only the hospital's staff can read them. If the PC itself is lost, send the file from any computer that can reach the cloud database. Run it once per file; a second run changes no record again but adds its own lines to the audit trail:

```bash
CLOUD_DATABASE_URL=... npx tsx scripts/offline.ts push-file offline-changes-20261228-1405.json
```

It prints how many changes went in, how many were already there and how many are to check, and writes the last ones to `<file>.to-check.json`.

`run` replaces `follow` and does everything it does; run only one of them. Besides the two addresses below it reads `KH_ONLINE_URL` (the web app's address, default the live site) and `KH_OFFLINE_DIR` (the folder for the hourly file). The commands read two addresses: `CLOUD_DATABASE_URL` (the web app's database; only read, apart from taking number blocks) and `LOCAL_DATABASE_URL` (the PC's own; refused unless it is on this computer). The two must be different databases. The log shows counts and positions only, never an address or a password.

```bash
npx tsx scripts/offline.ts setup          # the schema and the PC's own tables
npx tsx scripts/offline.ts copy           # copy everything from the cloud, then take number blocks
npx tsx scripts/offline.ts follow         # keep copying what changed; Ctrl+C stops it (add --once for a single cycle)
npx tsx scripts/offline.ts run            # the engine: follow, take over when the web app is gone, save the hourly file, send the work back (add --once for one look)
npx tsx scripts/offline.ts push-file <file>   # send a saved file of offline work to the cloud (needs only CLOUD_DATABASE_URL)
npx tsx scripts/offline.ts check          # catch up, then compare every table with the cloud's and fix what differs
```

`follow` copies every 15 minutes from 06:00 to 22:00 Nairobi time and every 2 hours at night, tops up the number blocks when less than half is left, and runs the check once a night between 02:00 and 05:00. A copy asks for a full copy again when the PC's position is not in the cloud's change list, when the list has a gap, or when 5,000 or more changes are waiting.

`docs/offline/pc-role.sql` holds the statements for the cloud login the PC uses (`kh_pc`: it reads what the PC copies and takes number blocks; it now also needs write rights, because to send the work done on the PC after an outage it can also add, change and remove records and write audit lines, and nothing else: it cannot read the audit trail's old and new values or change a staff account, a setting, a check-in table or a SHA, mail or reset table). Nothing runs it. It is run in two parts by two logins (the notes at the top of the file say which): a login that may create logins makes `kh_pc`, and the owner of the tables gives it its rights.

### Installing on the hospital PC

**What the installer holds.** One file, `KingdomHospitalOffline-<version>-setup.exe` (about 50 MB), made on Linux with NSIS. Inside: Node.js 24 (`node.exe`), PostgreSQL 18 (the embedded Windows build), the PC build of the app, the engine and the PC tool (`pc.cjs`) bundled with esbuild, the schema files, the Windows service wrapper (WinSW), the staff guide, the hospital's icon and the desktop program's own code (`lib/desktop`). On the PC it puts an icon called Kingdom Hospital on the desktop and in the Start menu. It holds no secret: no `AUTH_SECRET`, no database address and no `.env` file. The PC makes its own secrets when it is installed, and the cloud login is typed into the setup page on the PC. The web app (everything under `app/` and `components/`, its schema and its Worker bundle) is not changed by any of this.

**The desktop program.** The icon opens `Kingdom Hospital.exe`, an [Electron](https://www.electronjs.org) window onto the server on the PC (it holds no data; phones and other computers keep using the browser). Electron is not inside the installer: during the install the PC tool downloads the pinned version (about 150 MB, `desktop` in `installer/versions.json`), uses it only if its SHA-256 matches, unpacks it into `desktop\` and gives it the hospital's name and icon. A copy of the zip placed next to the setup file is used instead. If there is no internet, the install still succeeds and the icon opens the system in a window of Microsoft Edge or Google Chrome (a plain web shortcut when neither is there); running the installer again gets the program. An update keeps the downloaded Electron and replaces only the hospital's own files.

**Building it.** Linux only; Windows is not needed. The two tools are not part of the project and a new container does not have them:

```bash
apt-get install -y --no-install-recommends nsis p7zip-full
npm ci
npm run installer:build    # fetches the Windows pieces from npm (cached in installer/cache), builds the PC app, stages it, runs makensis
npm run installer:test     # the same steps with checks: the stage, the installer's size and contents, no secret inside, the database set-up
```

The installer and its checksum (`.sha256`, in `sha256sum -c` form) are written to `dist/`. `npm run installer:test` is separate from `npm test` because it builds the app, downloads about 290 MB (once, then cached) and runs `makensis`; it takes about four minutes. Its database checks need `PGTEST_CLOUD` and `PGTEST_PC` (two local databases, as for the offline tests); without them those checks are skipped. `installer/versions.json` pins the three Windows pieces with their npm integrity hashes and the Electron download with its SHA-256 (it must match the `electron` dev dependency; a test checks it), and holds the installer's version, which is also the file version Windows shows.

**On the PC** (Windows 10 or 11, 64-bit). The installer needs administrator rights, and Windows shows "unknown publisher" once, because the installer is not signed.

- Three Windows services start with the PC, with nobody signed in, as `NT AUTHORITY\NetworkService`: `KingdomHospitalDB` (PostgreSQL), `KingdomHospitalApp` (the app, and in front of it a small web server, the "front", that serves the setup page and the staff guide itself and passes every other request to the app) and `KingdomHospitalEngine` (the engine of "The three modes"). Windows restarts a service that stops.
- The PC's address is on port 80, or 8080 when 80 is taken. The app listens only inside the PC, and PostgreSQL only on the PC's own address. The firewall rule `KingdomHospitalPC` opens only the PC's port, only to the local subnet, on every network profile.
- Data is in `C:\ProgramData\Kingdom Hospital`: `config\pc.env` (the PC's settings and the cloud login; only the system, administrators and the services may read it), `data\` (the database), `offline-changes\` (the hourly files) and `logs\`. The programs are in `C:\Program Files\Kingdom Hospital`.
- The setup page, `http://localhost/setup` (or `:8080`), opens only on the PC itself. The staff guide is at `/guide` on the PC's address.

**First install, update and uninstall.** `docs/offline/first-install.md` is the checklist for the first install: what to see at each step and what to send back if it fails. To update, run the new installer: it keeps the data and the settings, and it stops before it touches anything when the PC is working offline or sending its work. The uninstaller (Windows Settings, Apps) removes the services and the firewall rule, and keeps all the data unless its box "Also delete the hospital data" is ticked and confirmed a second time.

**The PC tool.** `node.exe pc.cjs <command>`, in `C:\Program Files\Kingdom Hospital\pc`, with `--data <folder>` and `--program <folder>` only when they are not the defaults:

| Command | What it does |
| --- | --- |
| `install --version <n>` | sets up the PC (the installer runs it; safe to repeat) |
| `precheck` | may an install go over this PC? Exit code 0 yes, 10 it is working offline, 11 its state could not be read |
| `desktop [--near <folder>]` | gets the desktop program, or refreshes it after an update (the installer runs it); `--near` looks in that folder for the Electron zip first |
| `uninstall [--delete-data]` | removes the services and the firewall rule; the data stays unless `--delete-data` is given |
| `diagnose [--pause]` | saves a diagnostics file on the Desktop: ports, services, the names of the settings, the PC database's state, disk space, who may open what and the end of each log. No passwords |
| `push-file <file>` | sends a saved file of offline work to the web app |
| `app`, `engine` | what the app service and the engine service run |

**Still open.**

- The installer and the desktop program have never run on a real Windows PC. The program was run on Linux with the same Electron version, and the Windows download was checked and edited there. The first install is the first real test of the exe, the services, the folder permissions and the firewall rule.
- The PC's login on the cloud, `kh_pc`, exists on the real database (made on 28 December 2026 from `docs/offline/pc-role.sql`). Its password is not in the repository; it goes only into the PC's setup page.
- The installer is not published and not signed, and there are no automatic updates. Version 1 serves plain http on the hospital's network.

## Backups

A Cloudflare cron trigger runs `/api/backup` every night at 21:00 UTC, which is midnight in Nairobi. It copies every record table into Cloudflare KV (`BACKUPS`) and keeps each copy for 35 days. The audit trail only grows, so each night adds just its new lines under `trail/`, and those do not expire. The SHA tables are included once the schema has them: `hie_consents` (needed to carry on with open claims), `hie_events`, and `hie_log` for the last 400 days, which is the record of every call to SHA that DHA can ask to see. The staff check in tables are included the same way. Redeploy the Cloudflare copy after applying the schema, or the nightly backup does not know about them. Settings, Backups shows the history and has a Back up now button. The worker also leaves `cron/last-run`, `cron/last-result` and `cron/last-error` in KV so a failed run can be found.

To see what a backup holds, or restore one:

```bash
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... KV_NAMESPACE_ID=... DATABASE_URL=... npx tsx scripts/restore.ts 2026-11-15
```

Add `--yes` to replace the records with that backup, after `npm run db:apply`. Use the database login that owns the tables, the one `db:apply` uses: the triggers refuse to load records for any other. The audit trail is never emptied: lines the database is missing are added back from `trail/`, lines it has are left alone, and the restore writes a line of its own. The copies hold password hashes and patient data, including what records held before each change, so treat access to the Cloudflare account like access to the records.

## On phones

The app works in any phone browser and can be added to the home screen (it ships a manifest, icons and a service worker that caches nothing). On a phone a tab bar replaces the side menu, and inputs are sized so iPhones do not zoom.

## Local development

```bash
npm install
```

```bash
cp .env.example .env.local
```

Fill in `DATABASE_URL` and `AUTH_SECRET` (and `CRON_SECRET` if you call the backup endpoint yourself), then:

```bash
npm run dev
```

Checks that run on every pull request:

```bash
npm run typecheck && npm test && npm run build
```

## Database tasks

```bash
npm run db:apply
```

Creates or updates the tables. Safe to run again.

```bash
npm run db:seed
```

Loads sample patients, invoices and so on. Add `-- --force` to wipe and reload.

```bash
npm run db:admin
```

Creates an administrator and prints a temporary password. Pass the email first, then optionally `"--name=Full Name"`. Add `--reset` to set a new temporary password for an existing account. The person must choose their own at first sign in.

```bash
npm run db:clear -- --yes
```

Deletes every patient and other record, keeps staff accounts and the audit trail, and notes in the trail that it happened. Run this before real use.

## Deploy to Cloudflare

```bash
npm run cf:deploy
```

Run `npm run db:apply` first whenever `db/schema.sql` has changed, then deploy. The code reads columns that the schema adds, so deploying first would stop everyone signing in until the schema is applied. Needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment. Set the secrets once with `npx wrangler secret put DATABASE_URL`, `npx wrangler secret put AUTH_SECRET` and `npx wrangler secret put CRON_SECRET`, and the three `DHA_` secrets described above when SHA credentials arrive.

`scripts/cf-build.mjs` embeds the static files in the worker so no separate assets upload is needed. The worker is about 2.85 MiB compressed, inside the 3 MiB free plan limit (see Free plan limits to know).

## Deploy to Vercel

Vercel builds this repository on every push: a preview for a branch and production for `main`. Before the first use, add two environment variables under Project Settings, Environment Variables, for Production and Preview:

* `DATABASE_URL`: the same Neon connection string the Cloudflare copy uses.
* `AUTH_SECRET`: a new long random string, for example from `openssl rand -hex 32`. It signs sessions and check in codes. Passwords are checked inside the database, so it does not need to match Cloudflare.

Run `npm run db:apply` first whenever `db/schema.sql` has changed. Nightly backups run only on the Cloudflare copy.

## Before real patients

1. Run `npm run db:clear -- --yes` to remove the sample data. This also removes any SHA claims, so do it before the first real SHA visit.
2. Move the database to its own Neon project that is not shared with another app, then update the `DATABASE_URL` secret. Neon projects created through the Vercel integration cannot be created from the API, so create it at neon.com.
3. Nightly backups run, but they live in the same Cloudflare account. Keep an occasional copy elsewhere with Settings, Export all data. Neon's free plan also restores to any point in the last day only.
4. Change the administrator password, create one account per person, and review who needs access to which records.
5. Register with the Office of the Data Protection Commissioner and check data location rules. Patient data is sensitive personal data under the Kenya Data Protection Act, 2019.

## Free plan limits to know

Cloudflare Workers free: 100,000 requests a day and 10 ms of CPU per request. Neon free: compute sleeps after 5 minutes idle so the first request after a quiet period is slower, 100 compute hours a month per project, 1 GB storage per project.

The Worker may be 3 MiB compressed on the free plan, and every file in `public/` is inside it (`scripts/cf-build.mjs` embeds them). With the homepage photos, the share image, the font, the Excel writer, the cash-up screens, the audit trail and staff check in it is 2916 KiB of 3072 (`npx wrangler deploy --dry-run` prints the number), so there is about 156 KiB left. Check the dry run before adding a feature or a photo, and keep each photo under 120 KB. Past the limit the choices are the paid Workers plan or trimming code.

## Brand

The logo is `public/logo.svg` (full), `public/logo-mark.svg` (eye only), `public/logo.png` (transparent) and `app/icon.svg` (favicon). It was redrawn from a photo of the letterhead, so it is close but not the original artwork. Drop the original file over `public/logo.svg` to replace it everywhere. Colours follow the logo: azure `#2a6fae` for actions, the brick red stays inside the logo. All colours live in `app/globals.css`.

Hospital name, address, phone and email are in Settings, and so are the MFL code, FR code and facility level that SHA needs. KRA PIN, M Pesa Paybill and bank details start empty and print on invoices only once filled in.

## Conventions

No emojis and no dashes in visible text. Currency is KES. Dates and "today" use Nairobi time. Record numbers look like KH100124, invoices like INV1270, claims like SHA20260300.
