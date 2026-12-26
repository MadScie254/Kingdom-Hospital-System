# Staff check in: design

Status: built on `feat/staff-check-in`, then made simpler on `feat/simpler-check-in` after the first use: the setup code and the PIN are gone, a scan checks in by itself, and HR confirms new phones and screen entries. The README under Staff check in is the current description. The rest of this file is the first design.

## Intent

The hospital wants its workers to check in when they arrive and check out when they leave, with something that looks and feels like Kingdom Hospital and not like a generic form. The portal had an Attendance page, but it was read only, so nobody could check in there.

## Goals

* Checking in takes a few seconds on a worker's own phone.
* A worker without a phone can still check in at the entrance.
* Checking in from home, or for a friend, takes real effort.
* Records land in the portal's own attendance records.
* Anyone passing the entrance can see which areas are covered.

## Not in this version

Rosters, leave, overtime and payroll. Fingerprint hardware and location tracking. Anything about patients: the handover note asks people not to name them.

## Would make it a failure

A generic look, emojis or dashes in visible text, or honest staff being turned away often enough that they stop using it.

## Constraints

* Neon's free plan has limited compute hours, so the entrance screen must not poll the database.
* The Cloudflare copy of the portal shares the database and must stay within its 3 MiB size limit.

## Approaches

**The look**

1. The watch (picked): the eye in the logo becomes a 24 hour clock, each ring an area and each arc a shift, over the hospital's own building.
2. Lights on: the building, with a window lighting up as each person arrives.
3. Gate book: a large typographic register.

**Where it lives**

1. Inside the portal (picked): one set of staff accounts and attendance records.
2. A separate kiosk app: quicker to try, but staff details kept twice.

**Proving who is checking in, and from where**

1. A staff number on the screen: rejected, because anyone could check in a friend.
2. The worker's own phone scans a changing code on the entrance screen (picked). The phone says who they are and the code says they are there.
3. A staff number and PIN on the screen, kept for people without a phone.

## Decisions

* Each worker has a four digit staff number. An administrator hands out a six digit setup code, which works once and lasts 48 hours. It links one phone and sets a PIN.
* The entrance code changes every 30 seconds and is accepted for the half minute it shows and the next one.
* A scan counts when the phone and the screen reach the server from the same network. An administrator can turn this off.
* A shift is a row in `attendance`, so it is audited like every other record.
* The screen learns that something changed from a number in Vercel's Runtime Cache, and only then reads the database.
* Hosted on Vercel with Neon, from the same repository as the Cloudflare portal.

## Open

* The opening hours of each area in `lib/duty/rules.ts` are assumptions.
* The entrance needs a device with a browser that stays on.
