import type { Sql } from "./db";

/** Wrong passwords allowed in 15 minutes: for one account from one place, from one place whatever the account, and for one account from everywhere. */
const PER_ACCOUNT_AND_PLACE = 5;
const PER_PLACE = 30;
const PER_ACCOUNT = 50;

const RECENT = `select count(*) from login_attempts where ok = false and at > now() - interval '15 minutes'`;

/**
 * Writes a sign-in try down as a failure before the password is looked at, one caller at a time. Tries sent all at once
 * would otherwise each find the same count and all be let through. Run these as one transaction: the last returns the
 * try's id, or nothing when the caller is locked out.
 */
export const takeTry = (s: Sql, who: string, from: string) => [
  s.query(`select pg_advisory_xact_lock(hashtext('kh_login:' || lower($1::text)))`, [who]),
  s.query(`select pg_advisory_xact_lock(hashtext('kh_login_from:' || $1::text))`, [from]),
  s.query(
    `insert into login_attempts (email, ip, ok) select $1::text, $2::text, false
     where (${RECENT} and lower(email) = lower($1::text) and ip = $2::text) < ${PER_ACCOUNT_AND_PLACE}
       and ($2::text = '' or (${RECENT} and ip = $2::text) < ${PER_PLACE})
       and (${RECENT} and lower(email) = lower($1::text)) < ${PER_ACCOUNT}
     returning id`,
    [who, from],
  ),
];
