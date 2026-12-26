/** Every statement staff check in sends to the database. Shifts are rows of the attendance records. */
import { SHIFTS, STALE_HOURS, UNDO_MINUTES, firstName, lateBy, leftEarly, type Place, type ShiftId } from "../../duty/rules";
import { actAs, audit, type Sql } from "../db";

export type Person = { id: number; staffNo: string; name: string; role: string; area: string; shift: ShiftId };
/** A person with the phone they are holding. What a 'new' phone records waits for HR; a 'waiting' phone records nothing. */
export type Phone = Person & { phoneId: number; phone: "new" | "ok" | "waiting"; linkedAt: string };
export type Status = { onDuty: boolean; inAt: string | null; outAt: string | null };
export type Handover = { from: string; shift: string; text: string };
export type Via = "phone" | "screen";

const PERSON = `p.id, p.staff_no as "staffNo", p.name, p.role, p.area, p.shift`;
const FRESH = `(data->>'inAt')::timestamptz > now() - interval '${STALE_HOURS} hours'`;
const eat = (t: string, format: string) => `to_char(${t} at time zone 'Africa/Nairobi', '${format}')`;
const iso = (t: string) => `to_char(${t} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const actorOf = (p: Person) => `${p.name} (${p.staffNo})`;
const one = async <T>(s: Sql, text: string, params: unknown[] = []) => ((await s.query(text, params)) as T[])[0] ?? null;

// ---- people and phones

export const personByNo = (s: Sql, staffNo: string) => one<Person>(s, `select ${PERSON} from duty_people p where p.staff_no = $1 and p.active`, [staffNo]);
export const personById = (s: Sql, id: number) => one<Person>(s, `select ${PERSON} from duty_people p where p.id = $1 and p.active`, [id]);
export const phoneByToken = (s: Sql, hash: string) =>
  one<Phone>(s, `select ${PERSON}, d.id as "phoneId", d.status as phone, ${iso("d.linked_at")} as "linkedAt" from duty_devices d join duty_people p on p.id = d.person_id where d.token_hash = $1 and d.revoked_at is null and p.active`, [hash]);

export async function statusOf(s: Sql, personId: number): Promise<Status> {
  const row = await one<Status>(s, `select data->>'inAt' as "inAt", data->>'outAt' as "outAt", (data->>'outAt' is null and ${FRESH}) as "onDuty" from attendance where data->>'personId' = $1::text order by (data->>'inAt')::timestamptz desc limit 1`, [personId]);
  return row ?? { onDuty: false, inAt: null, outAt: null };
}

/**
 * Links this phone, dated to when it scanned. A first phone is in use at once. A second one for the same
 * person only waits, and takes the place of any that was already waiting. Linking again with the same scan
 * is the same phone asking twice, because the first answer never reached it.
 */
export async function linkPhone(s: Sql, p: Person, hash: string, oldHash: string, label: string, at: number) {
  await s.transaction([
    actAs(s, actorOf(p)),
    s.query(
      `update duty_devices set revoked_at = now() where revoked_at is null and (token_hash = $1 or (person_id = $2 and (status = 'waiting' or (status = 'new' and linked_at = to_timestamp($3::double precision / 1000)))))`,
      [oldHash, p.id, at],
    ),
    s.query(
      `insert into duty_devices (person_id, token_hash, label, linked_at, status) values ($1::int, $2, $3, to_timestamp($4::double precision / 1000), case when exists (select 1 from duty_devices where person_id = $1::int and revoked_at is null and status <> 'waiting') then 'waiting' else 'new' end)`,
      [p.id, hash, label, at],
    ),
    audit(s, actorOf(p), "duty.phone.link", "dutyPeople", p.id),
  ]);
}

// ---- checking in and out

/**
 * The statement that opens a shift at `at`. Nothing happens while one is already open. A shift never starts
 * before the last one ended. With `onlyIfNoneSince`, nothing happens either if any shift ran after `at`.
 * What still waits for HR is marked.
 */
export const openShift = (s: Sql, p: Person, via: Via, at: number, confirm: boolean, onlyIfNoneSince = false) => {
  const mine = `data->>'personId' = $1::int::text`;
  return s.query(
    `insert into attendance (data)
     select jsonb_build_object('personId', p.id, 'staffNo', p.staff_no, 'staffId', case when p.source = 'staff' then p.source_id end, 'name', p.name, 'role', p.role, 'area', p.area, 'shift', p.shift, 'date', ${eat("t.at", "YYYY-MM-DD")}, 'checkIn', ${eat("t.at", "HH24:MI")}, 'checkOut', '', 'inAt', ${iso("t.at")}, 'outAt', null, 'status', $2::text, 'via', $3::text)
       || case when $5::boolean then '{"inToConfirm": true}'::jsonb else '{}'::jsonb end
     from duty_people p, (select greatest(to_timestamp($4::double precision / 1000), (select max((data->>'outAt')::timestamptz) from attendance where ${mine})) as at) t
     where p.id = $1::int and p.active
       and not ($6::boolean and exists (select 1 from attendance where ${mine} and (data->>'outAt' is null or (data->>'outAt')::timestamptz > to_timestamp($4::double precision / 1000))))
     on conflict do nothing returning id`,
    [p.id, lateBy(p.shift, at) ? "Late" : "Present", via, at, confirm, onlyIfNoneSince],
  );
};

/** Opens a shift. A forgotten one from long ago is closed first. Asking twice leaves the first one open. */
export async function checkIn(s: Sql, p: Person, via: Via, at: number, confirm: boolean): Promise<{ inAt: string; late: number; already: boolean }> {
  const late = lateBy(p.shift, at);
  const [, , added, open] = (await s.transaction([
    actAs(s, actorOf(p)),
    s.query(`update attendance set data = data || jsonb_build_object('outAt', data->>'inAt', 'checkOut', 'Not recorded', 'outVia', 'missed'), updated_at = now() where data->>'personId' = $1::text and data->>'outAt' is null and not (${FRESH})`, [p.id]),
    openShift(s, p, via, at, confirm),
    s.query(`select data->>'inAt' as "inAt" from attendance where data->>'personId' = $1::text and data->>'outAt' is null`, [p.id]),
  ])) as any[];
  return { inAt: open[0].inAt, late: added.length ? late : 0, already: !added.length };
}

/** Closes the open shift, with the note for whoever comes next. Null when the person was not checked in. */
export async function checkOut(s: Sql, p: Person, via: Via, note: string, confirm: boolean): Promise<{ inAt: string; outAt: string; early: boolean } | null> {
  const open = await one<{ id: number; inAt: string; shift: ShiftId }>(s, `select id, data->>'inAt' as "inAt", data->>'shift' as shift from attendance where data->>'personId' = $1::text and data->>'outAt' is null and ${FRESH}`, [p.id]);
  if (!open) return null;
  const early = leftEarly(SHIFTS[open.shift] ? open.shift : p.shift, Date.parse(open.inAt), Date.now());
  const marks = { ...(confirm ? { outToConfirm: true } : {}), ...(early ? { early: true } : {}) };
  const [, done] = (await s.transaction([
    actAs(s, actorOf(p)),
    s.query(
      `update attendance set data = data || jsonb_build_object('outAt', ${iso("now()")}, 'checkOut', ${eat("now()", "HH24:MI")}, 'outVia', $2::text, 'note', $3::text) || $4::jsonb, updated_at = now() where id = $1 and data->>'outAt' is null returning data->>'inAt' as "inAt", data->>'outAt' as "outAt"`,
      [open.id, via, note, JSON.stringify(marks)],
    ),
  ])) as any[];
  return done[0] ? { ...done[0], early } : null;
}

/** Takes back a check in this person's phone has only just made. */
export async function undoCheckIn(s: Sql, p: Person): Promise<boolean> {
  const [, gone] = (await s.transaction([
    actAs(s, actorOf(p)),
    s.query(`delete from attendance where data->>'personId' = $1::text and data->>'outAt' is null and data->>'via' = 'phone' and created_at > now() - interval '${UNDO_MINUTES} minutes' returning id`, [p.id]),
  ])) as any[];
  return gone.length > 0;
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

// ---- the entrance screen and the hospital

export const liveScreen = (s: Sql, id: number) =>
  one<{ id: number; name: string }>(s, `update duty_screens set seen_at = now() where id = $1 and revoked_at is null returning id, name`, [id]);
const setting = async (s: Sql, key: string) => (await one<{ value: string }>(s, `select value from app_config where key = $1`, [key]))?.value;
export const wifiRequired = async (s: Sql) => (await setting(s, "duty_wifi")) !== "off";
/** Where the entrance is, for phones that are not on its network. Null until an administrator sets it. */
export async function hospitalPlace(s: Sql): Promise<Place | null> {
  try {
    const p = JSON.parse((await setting(s, "duty_place")) || "null") as Place | null;
    return p && Number.isFinite(p.lat) && Number.isFinite(p.lng) ? p : null;
  } catch {
    return null;
  }
}
export type ShiftRow = { id: number; personId: string; name: string; area: string; shift: ShiftId; inAt: string; outAt: string | null; outVia: string | null };
/** The last day of shifts, which is what the watch draws. */
export const watchShifts = async (s: Sql) =>
  (await s.query(
    `select id, data->>'personId' as "personId", data->>'name' as name, data->>'area' as area, data->>'shift' as shift, data->>'inAt' as "inAt", data->>'outAt' as "outAt", data->>'outVia' as "outVia" from attendance where data->>'personId' is not null and data->>'area' is not null and ((data->>'inAt')::timestamptz > now() - interval '24 hours' or (data->>'outAt')::timestamptz > now() - interval '24 hours') order by id`,
  )) as ShiftRow[];
