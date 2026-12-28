# Offline backup on a hospital PC: design

Status: proposed on 28 December 2026 and changed the same day (SHA left off the PC, no working on the PC while the internet works). Waiting for approval.

## Intent

When the internet or the cloud is down, staff keep working on one PC inside the hospital. When the internet returns, that work goes into the web app by itself. The web app stays the main system and does not change. In staff's words, the PC is the offline hospital system and the web app is the online hospital system.

In the user's words: build the system into an exe file so it works offline; think about clocking in offline; "dont temper with web app let it stay"; the exe works as a backup when there is no network; "please manage the tokens".

## Goals

* One installer (.exe) for one Windows PC. Nothing else to install: the database is inside it.
* While the internet works, the PC keeps a copy of the web app's records, at most 15 minutes old. Staff keep using the web app.
* When the cloud cannot be reached, staff open the PC's address in a browser on any computer or phone on the hospital Wi-Fi and keep working: registration, visits, lab, pharmacy, billing, cash-up, and check in by staff number. Every role has its screens, from doctors to HR and administrators. Only SHA is left out (see Not in this version).
* When the internet returns, the PC sends the offline work to the cloud by itself and goes back to being a read-only copy. Staff return to the web app.
* Numbers given out offline (MRN, invoice, SHA claim, cash-up) never clash with numbers the web app gives out.
* Nothing is lost or overwritten silently. Anything that clashes goes to a list for an administrator.

## Not in this version

* Any change to how the web app looks or works. Shared code may gain switches, but they are off in the web app.
* Scanning with a phone while offline, because each phone would need linking to the PC first. Offline check in is by staff number on the entrance screen, and HR confirms these entries, as it does today.
* SHA and DHA (eligibility checks, consent, claims). On the PC these screens show a note: "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app)." The `/api/hie` routes answer with the same note. Fields that only store data, such as a patient's SHA number or an invoice's payer, stay, so billing works. A SHA bill made offline is saved, goes up to the cloud, and its claim is sent from the web app.
* Email alerts. They need the internet, so they wait for the web app.
* Working on the PC while the internet works. The PC stays read-only while the cloud can be reached. It could be added later as a stage of its own.
* Automatic updates. A new installer is downloaded and run by hand, and the data is kept.
* A secure (https) address on the Wi-Fi, which needs a web address the hospital owns. Version 1 uses http (see Security).
* Reaching the PC from outside the hospital.
* A signed installer. Windows shows an "unknown publisher" warning once, at install: click More info, then Run anyway.

## Would make it a failure

* Records lost or silently overwritten after the PC sends its offline work.
* Two patients or invoices with the same number.
* Staff working on the PC and on the web app at the same time without knowing it.
* The web app behaving differently.

## Constraints

* The web app runs on Cloudflare (3 MiB limit) and Vercel, on Neon's free plan, whose compute hours are limited. The PC must let the cloud database sleep between copies.
* The database uses PostgreSQL features (plpgsql triggers, the audit hash chain, `crypt`, advisory locks, sequences), so the PC runs PostgreSQL too, and the app's SQL runs unchanged against it. The PC runs PostgreSQL 18, the same major version as Neon.
* The web app's database schema does not change. The PC's own tables exist only on the PC. The one change to the live database is a new login role for the PC with the rights it needs. It is made only when the user asks, and the exact statements are shown first.
* The installer is built here on Linux with NSIS. The Windows pieces come from npm: `node-win-x64` for Node.js, `@embedded-postgres/windows-x64` for PostgreSQL 18, and `node-windows` for the services. Windows is not available here, so the first install on the PC is the first real test.
* GitHub Actions is locked by a billing problem, so installers are built here and attached to a GitHub release. The repository is public, so the download needs no sign-in.
* Token budget: built in stages, with the spend reported after each stage. If a stage runs 50% over its estimate, work stops and I ask before going on.

## Approaches considered

1. The PC in charge all the time, with the web app as its copy. Rejected: it changes the web app, which must stay as it is.
2. An offline copy inside each browser. Rejected: billing and pharmacy cannot work offline that way, and each computer sees only its own offline work.
3. A backup PC used only while the cloud cannot be reached. **Picked.**

## Design

### On the PC

* The installer holds Node.js, the app built for Node, and PostgreSQL. It sets up three Windows services, the database, the app and the engine (see the calls made in stage 4), which start with the PC without anyone signing in. It opens the app's port to the private network in the Windows firewall. Data lives in `C:\ProgramData\Kingdom Hospital`.
* A setup page on the PC itself (`http://localhost:<port>/setup`) takes the cloud connection for the PC's own database role, then copies everything down.
* The web app talks to Neon over HTTP, which a local PostgreSQL does not speak. With the backup switch on, the app uses a small adapter with the same two calls (query and transaction) over a normal PostgreSQL connection. With the switch off, the code path is the one the web app has today.
* The PC's own state (how far it has followed, the reserved number blocks, the list of offline changes to check, its own entrance screens) lives in tables that exist only on the PC. Check-ins (`attendance`) are in the audit trail like every other record, so no separate change log is kept; the check-in administration is refused while the PC is offline.
* The app runs with a backup switch on (an environment variable). With the switch off, as in the web app, every code path stays as it is today.

### While the internet works: following the web app

* Every 15 minutes from 06:00 to 22:00, and every 2 hours at night, the PC reads what changed in the cloud since its last copy. The audit change list (`audit_changes`) says which records changed. It keeps only the changed fields, trims very large values and never holds password hashes, so the PC takes only the record numbers from it and then reads each of those records whole from the cloud. Small tables with no change records, such as `duty_people` and the check-in keys of `app_config`, are copied whole. The mail relay token and alert addresses in `app_config` stay in the cloud, because email waits for the web app. The PC writes these with `app.bulk_load = on`, so its own audit trail does not count them as its own changes.
* Reserved numbers: the three numbers people see (patient number, invoice number, cash-up number) are taken from the cloud in blocks while online and kept for offline use: 200 patient numbers, 1,000 invoice numbers and 100 cash-up numbers. A block is taken under a short table lock, so no web app record can land inside it. A new block is taken when less than half of the old one is left. The web app sees a jump in that numbering when a block is taken. Plain record ids need no block: when the PC takes over, its ids start at 1,000,000,000, or above the highest id it holds, a range no cloud sequence reaches.
* Once a night the PC compares a row count and a checksum for each table with the cloud, and copies again any table that differs. This catches what the change list cannot, such as a restore or a bulk load.
* While the cloud can be reached, the PC is read-only. Every page says "The internet is working. Use the online hospital system (the web app)." with a link.

### Offline

* The PC switches to offline when the cloud has not answered for 2 minutes. It checks every 30 seconds. A banner says "Offline hospital system: working on the hospital PC, copy from <time>".
* Staff sign in with the same email and password as in the web app, because the accounts are copied.
* All record work is allowed. New numbers and ids come from the reserved blocks.
* The PC's own audit trail records everything, in a chain of its own.
* Check in: the entrance screen opens the PC's `/watch` page, which is set up once on the PC. Staff type their staff number, and HR confirms these entries afterwards.
* An administrator can also press "Work offline now" on the PC, for when the internet works but the web app is down. It asks for the administrator's password.
* If a reserved block runs out during an outage, the PC refuses new records of that kind with a clear message. Other work goes on.
* While offline, the PC saves its offline changes to a file every hour, and to a second folder if the administrator sets one (a USB drive, for example). If the PC dies, that file is what is left.

### When the internet returns: sending the offline work

* As soon as the cloud answers, the PC stops taking new work and sends what changed offline, read from its own audit change list (check-in rows included).
  * New records are inserted with their offline ids and numbers.
  * Changed or deleted records are applied if the web app's copy did not change during the outage. This is a compare-and-set: the change is applied only where the cloud still holds the value the PC saw when the outage began, field by field, so edits to different fields of one record both survive. Several offline edits of one record are joined into one. If the web app's copy did change, the web app's version stays and the PC's version goes on a list, "Offline changes to check", on the PC's administration page.
  * Clashes such as the same bed taken twice go on the same list.
* Each change is made in the cloud with `app.actor` set to "<person> (offline on the hospital PC, <time>)", so the web app's own audit trail records it. Each batch also adds one summary line that carries the PC's own trail lines for that period (sign-ins, record opens), in pieces of 500, so nothing done offline is missing from the cloud's trail.
* Changes go in batches, each in one transaction. A batch is marked as sent only after it commits, so a cut connection only repeats that batch.
* Then the PC copies down once more and goes back to read-only.

### Security

* PostgreSQL on the PC listens only on the PC itself. Only the app's port is open, and only to the private network.
* The PC connects to the cloud database with a role of its own, so it can be cut off without touching the web app.
* Version 1 serves plain http on the hospital Wi-Fi, so someone on that Wi-Fi with the right tools could read the traffic. The Wi-Fi must be staff-only, with a strong password. A secure https address needs a web address the hospital owns, and comes later.
* The PC holds patient records and staff password hashes, so it needs BitLocker turned on (with the TPM only and no start-up PIN, so the PC comes back by itself after a power cut or an update restart), a Windows password and a locked room.
* On the PC only, session cookies go without the Secure flag, because http cannot carry them otherwise. The backup switch controls this.

### What staff do

* The installer shows the PC's address (its name and a fixed IP). The administrator reserves that IP in the router so it never changes, and puts the address on a bookmark on each computer.
* When the internet goes down, open the bookmark "Kingdom Hospital offline", which is the PC's address. Switch the entrance screen to the PC's `/watch` page.
* When the internet comes back, the PC says when it has sent everything. Go back to the web app.

## Stages and estimates

Written tokens, then my working time. The basis: the audit log took about 0.45 million written tokens and 1.5 hours.

1. Run on a plain PC: a Node build, a local PostgreSQL, the backup switch, and the note that replaces the SHA screens. About 0.25 to 0.4 million, 1 to 1.5 hours.
2. Following the web app, with reserved numbers. About 0.3 to 0.5 million, 1 to 2 hours.
3. The offline switch, sending the work back, and the list of changes to check. About 0.6 to 1 million, 2 to 3.5 hours.
4. The Windows installer, the setup page and the staff guide. About 0.3 to 0.5 million, 1.5 to 3 hours.
5. An end-to-end test on two local databases: an outage, the work going back, and clashes. About 0.2 to 0.4 million, 1 to 1.5 hours.

The total is about 1.7 to 2.8 million written tokens and 6.5 to 11.5 hours, over 2 to 4 sittings. With re-reading, about 250 to 450 million tokens are processed in all.

### How the tokens are kept down

* Each stage ends in something that works on its own. After stage 2 the PC already gives a read-only copy to open during an outage, for about 0.55 to 0.9 million tokens.
* I report the tokens and time spent after each stage. If a stage runs 50% over its estimate, I stop and ask before going on.
* No helper agents unless you ask for one. Searches and short reads, not whole files. One review of the whole branch at the end, by me.
* The design is fixed before the plan, and the plan before the code, so nothing is built twice.

## Risks

* The copy can be up to 15 minutes old when an outage starts, so the newest web app records may be missing on the PC until the internet returns.
* If the PC fails during an outage, the offline work since the outage began is lost. Keep paper forms as the last resort.
* Windows services and the firewall rule are untested until the first install.
* Neon's free compute hours: staff keep the database awake in the day anyway, and night copies are two hours apart. If usage climbs, the copies are spaced out further.
* PostgreSQL 18 for Windows from npm includes `pgcrypto`, which the app uses (checked in the package's file list). It is still proved on a real Windows PC at install.

## Calls made without asking (can be changed)

* Offline check in by staff number only.
* Plain http on the Wi-Fi in version 1.
* A copy every 15 minutes in the day and hourly at night.
* The PC switches to offline by itself after 2 minutes without the cloud.
* When the web app and the PC both changed a record, the web app's version stays and the PC's version goes on the list.
* Updates by downloading the new installer.
* Block sizes for reserved numbers: 200 patient numbers, 1,000 invoice numbers, 100 cash-up numbers. Plain ids start at 1,000,000,000 when the PC takes over.
* Night copies every 2 hours, and a checksum check once a night.
* A hand switch, "Work offline now", for an administrator.
* An hourly file of the offline changes, saved to a second folder if one is set.
* SHA is not on the PC. Its screens show a note that SHA will soon be available there, and point to the web app.
* The PC is read-only while the internet works. Working on the PC then is left out.

Calls made in stage 3 (working offline and sending the work back), also open to change:

* Only an outage the PC started itself ends by itself, after two good looks 30 seconds apart at both the web app and its database. An outage started by hand ends when an administrator presses "Send offline work and go back online".
* "Work offline now" asks for the administrator's own password, so a screen left open cannot start it.
* While offline the PC refuses what cannot be sent back safely: staff accounts and passwords, e-mail and the check-in administration. SHA answers "will soon be available" in every mode.
* The work goes back in batches of 100 records, each batch one transaction, marked as sent only after it committed; a cut connection carries on from the last batch, and the PC tries again after 5 minutes. The cloud login for the PC gets write rights for this (`docs/offline/pc-role.sql`, not applied to the real database yet).
* Each record is compared field by field. The web app's version wins when both sides changed the same field, when the record was removed or changed in the web app, or when the web app refuses it (a bed taken by someone else). The PC's version goes on the list "Offline changes to check", with both versions, who made it and when. A deletion is made only when the record is unchanged in the web app.
* Every change made in the cloud for the PC carries the person's name and "(offline on the hospital PC, <time>)".
* If the PC takes more record changes while it is sending, it goes round again, up to three times; the closing copy of the web app is rolled back if it finds work the sending did not carry, so nothing is written over.
* A record opened in the last moments before the PC starts to return, by a request that was still running, may be missing from the copy of the PC's audit trail kept in the web app: the closing copy of the web app replaces the PC's own trail. Nothing that changes a record is affected, because a change always has its own line in the change list that is sent.
* The PC looks at the web app's robots page, not at its database, so a web app that answers while its database is down is noticed only at the next copy (up to 15 minutes by day, up to 2 hours at night). An administrator can start the offline work by hand at once.
* The hourly file is named `offline-changes-YYYYMMDD-HHmm.json` in Nairobi time, the newest three stay in each folder, and `push-file` sends one from any computer that can reach the cloud database. The file holds patient records.
* When a reserved block of numbers runs out the screen says so in plain words and the rest of the work goes on.

Calls made in stage 4 (the Windows installer), also open to change:

* Three Windows services, not two: `KingdomHospitalDB`, `KingdomHospitalApp` and `KingdomHospitalEngine`. The engine is its own process, so Windows can keep it running when the app stops.
* The setup page and the staff guide are served by a small "front" that sits in front of the app, in plain HTML and Node outside the Next app. They work while the app is down, and the web app's code and Worker size do not change. The front serves `/setup` only to a person at the PC itself (from another computer it answers "Not found."), gives its own pages a strict content policy, and writes the caller's real address into the header the app already reads for the audit trail.
* The PC's address is on port 80, or 8080 when 80 is taken. The app listens inside the PC on 3811 and PostgreSQL on 54329 (or the next free port of each), both on the PC only.
* The firewall rule `KingdomHospitalPC` opens only the PC's port, only to the local subnet, on every network profile: Windows often marks a Wi-Fi network "Public", so a rule for "Private" only would silently not apply.
* The services run as `NT AUTHORITY\NetworkService`, never as SYSTEM or an administrator. The cloud login lives only in `C:\ProgramData\Kingdom Hospital\config\pc.env`; service definitions, command lines and logs never hold it. The database administrator's password is in `config\pg-admin.env`, readable by SYSTEM and Administrators only, so a repeat install can still reach the database. The app and the engine never read it.
* The PC's database is made with `initdb --locale=C -E UTF8` and `timezone = 'UTC'` (the cloud's collation and time), a login role `kh_app` that is not a superuser, and password login on the PC's own address only.
* On Windows `initdb` drops the Administrators rights from its own token, so the empty database folder gets a temporary grant for Authenticated Users while `initdb` runs, and is reset straight after. This is the likeliest place for the first install to fail, and `docs/offline/first-install.md` says what to read when it does.
* An install over a PC that is working offline or sending its work is refused before anything is stopped. An update replaces the program folders and keeps the data and the settings. A data folder left half-made by a power cut is moved aside to `data.unfinished-<time>`, never deleted.
* The uninstaller keeps all the data unless the administrator ticks a box and confirms a second time.
* Windows 10 or 11, 64-bit. The installer is not signed (Windows shows "unknown publisher" once) and there are no automatic updates. Nothing is published without the owner's say-so: the first installer is for the first install on a real PC.
* The installer's tests run with `npm run installer:test`, not `npm test`, because they build the app, fetch about 140 MB from npm (cached) and run `makensis`.
