/** Every statement staff check in sends to the database. Shifts are rows of the attendance records. */
import { SHIFTS, STALE_HOURS, firstName, lateBy, type ShiftId } from "../../duty/rules";
import { actAs, audit, type Sql } from "../db";

export type Person = { id: number; staffNo: string; name: string; role: string; area: string; shift: ShiftId; hasPin: boolean };
export type Status = { onDuty: boolean; inAt: string | null; outAt: string | null };
export type Handover = { from: string; shift: string; text: string };
export type Via = "phone" | "screen";

const PERSON = `p.id, p.staff_no as "staffNo", p.name, p.role, p.area, p.shift, p.pin_hash is not null as "hasPin"`;
const FRESH = `(data->>'inAt')::timestamptz > now() - interval '${STALE_HOURS} hours'`;
const EAT = (format: string) => `to_char(now() at time zone 'Africa/Nairobi', '${format}')`;
const ISO = `to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const actorOf = (p: Person) => `${p.name} (${p.staffNo})`;
const one = async <T>(s: Sql, text: string, params: unknown[] = []) => ((await s.query(text, params)) as T[])[0] ?? null;

// ---- people and phones

export const personByNo = (s: Sql, staffNo: string) => one<Person>(s, `select ${PERSON} from duty_people p where p.staff_no = $1 and p.active`, [staffNo]);
export const personById = (s: Sql, id: number) => one<Person>(s, `select ${PERSON} from duty_people p where p.id = $1 and p.active`, [id]);
export const personByPhone = (s: Sql, hash: string) =>
  one<Person>(s, `select ${PERSON} from duty_devices d join duty_people p on p.id = d.person_id where d.token_hash = $1 and d.revoked_at is null and p.active`, [hash]);

export async function statusOf(s: Sql, personId: number): Promise<Status> {
  const row = await one<Status>(s, `select data->>'inAt' as "inAt", data->>'outAt' as "outAt", (data->>'outAt' is null and ${FRESH}) as "onDuty" from attendance where data->>'personId' = $1::text order by (data->>'inAt')::timestamptz desc limit 1`, [personId]);
  return row ?? { onDuty: false, inAt: null, outAt: null };
}

// ---- checking in and out

/** Opens a shift. A forgotten one from long ago is closed first. Asking twice leaves the first one open. */
export async function checkIn(s: Sql, p: Person, via: Via): Promise<{ inAt: string; late: number; already: boolean }> {
  const late = lateBy(p.shift, Date.now());
  const [, , added, open] = (await s.transaction([
    actAs(s, actorOf(p)),
    s.query(`update attendance set data = data || jsonb_build_object('outAt', data->>'inAt', 'checkOut', 'Not recorded', 'outVia', 'missed'), updated_at = now() where data->>'personId' = $1::text and data->>'outAt' is null and not (${FRESH})`, [p.id]),
    s.query(
      `insert into attendance (data) select jsonb_build_object('personId', id, 'staffNo', staff_no, 'staffId', case when source = 'staff' then source_id end, 'name', name, 'role', role, 'area', area, 'shift', shift, 'date', ${EAT("YYYY-MM-DD")}, 'checkIn', ${EAT("HH24:MI")}, 'checkOut', '', 'inAt', ${ISO}, 'outAt', null, 'status', $2::text, 'via', $3::text) from duty_people where id = $1 and active on conflict do nothing returning id`,
      [p.id, late ? "Late" : "Present", via],
    ),
    s.query(`select data->>'inAt' as "inAt" from attendance where data->>'personId' = $1::text and data->>'outAt' is null`, [p.id]),
  ])) as any[];
  return { inAt: open[0].inAt, late: added.length ? late : 0, already: !added.length };
}

/** Closes the open shift, with the note for whoever comes next. Null when the person was not checked in. */
export async function checkOut(s: Sql, p: Person, via: Via, note: string): Promise<{ inAt: string; outAt: string } | null> {
  const [, done] = (await s.transaction([
    actAs(s, actorOf(p)),
    s.query(
      `update attendance set data = data || jsonb_build_object('outAt', ${ISO}, 'checkOut', ${EAT("HH24:MI")}, 'outVia', $2::text, 'note', $3::text), updated_at = now() where data->>'personId' = $1::text and data->>'outAt' is null and ${FRESH} returning data->>'inAt' as "inAt", data->>'outAt' as "outAt"`,
      [p.id, via, note],
    ),
  ])) as any[];
  return done[0] ?? null;
}

/** The latest note left in this area in the last day, by someone else. */
export async function handoverFor(s: Sql, area: string, exceptId: number): Promise<Handover | null> {
  const row = await one<{ name: string; shift: ShiftId; text: string }>(
    s,
    `select data->>'name' as name, data->>'shift' as shift, data->>'note' as text from attendance where data->>'area' = $1 and coalesce(data->>'note', '') <> '' and data->>'personId' <> $2::text and (data->>'outAt')::timestamptz > now() - interval '24 hours' order by (data->>'outAt')::timestamptz desc limit 1`,
    [area, exceptId],
  );
  return row && { from: firstName(row.name), shift: (SHIFTS[row.shift]?.name ?? "").toLowerCase(), text: row.text };
}

// ---- codes and PINs

/** Five wrong codes or PINs in a quarter of an hour lock that staff number. */
export async function locked(s: Sql, staffNo: string): Promise<boolean> {
  const row = await one<{ n: number }>(s, `select count(*)::int as n from duty_attempts where staff_no = $1 and at > now() - interval '15 minutes'`, [staffNo]);
  return (row?.n ?? 0) >= 5;
}
export const wrongTry = (s: Sql, staffNo: string) => s.query(`insert into duty_attempts (staff_no) values ($1)`, [staffNo]);

/** Spends a setup code. It works once. Returns whose it was, or null. */
export async function useCode(s: Sql, staffNo: string, code: string): Promise<number | null> {
  const row = await one<{ personId: number }>(
    s,
    `update duty_codes set used_at = now() where id = (select c.id from duty_codes c join duty_people p on p.id = c.person_id where p.staff_no = $1 and p.active and c.used_at is null and c.expires_at > now() and c.code_hash = crypt($2, c.code_hash) order by c.id desc limit 1) and used_at is null returning person_id as "personId"`,
    [staffNo, code],
  );
  return row?.personId ?? null;
}
export const personByPin = (s: Sql, staffNo: string, pin: string) =>
  one<Person>(s, `select ${PERSON} from duty_people p where p.staff_no = $1 and p.active and p.pin_hash is not null and p.pin_hash = crypt($2, p.pin_hash)`, [staffNo, pin]);
export const setPin = (s: Sql, personId: number, pin: string) => s.query(`update duty_people set pin_hash = crypt($2, gen_salt('bf', 8)) where id = $1`, [personId, pin]);

/** One live phone for each person, and one person for each phone. */
export async function linkPhone(s: Sql, p: Person, hash: string, oldHash: string, label: string) {
  await s.transaction([
    actAs(s, actorOf(p)),
    s.query(`update duty_devices set revoked_at = now() where revoked_at is null and (person_id = $1 or token_hash = $2)`, [p.id, oldHash]),
    s.query(`insert into duty_devices (person_id, token_hash, label) values ($1, $2, $3)`, [p.id, hash, label]),
    audit(s, actorOf(p), "duty.phone.link", "dutyPeople", p.id),
  ]);
}

// ---- the entrance screen

export const liveScreen = (s: Sql, id: number) =>
  one<{ id: number; name: string }>(s, `update duty_screens set seen_at = now() where id = $1 and revoked_at is null returning id, name`, [id]);
export async function wifiRequired(s: Sql): Promise<boolean> {
  const row = await one<{ value: string }>(s, `select value from app_config where key = 'duty_wifi'`);
  return row?.value !== "off";
}
export type ShiftRow = { id: number; personId: string; name: string; area: string; shift: ShiftId; inAt: string; outAt: string | null; outVia: string | null };
/** The last day of shifts, which is what the watch draws. */
export const watchShifts = async (s: Sql) =>
  (await s.query(
    `select id, data->>'personId' as "personId", data->>'name' as name, data->>'area' as area, data->>'shift' as shift, data->>'inAt' as "inAt", data->>'outAt' as "outAt", data->>'outVia' as "outVia" from attendance where data->>'personId' is not null and data->>'area' is not null and ((data->>'inAt')::timestamptz > now() - interval '24 hours' or (data->>'outAt')::timestamptz > now() - interval '24 hours') order by id`,
  )) as ShiftRow[];
