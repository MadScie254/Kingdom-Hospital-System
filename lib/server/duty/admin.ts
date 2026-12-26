/** What Human resources does: staff numbers, confirming phones and entries, the hospital's location and entrance screens. Administrator only. */
import { AREAS, SHIFT_IDS, STAFF_NO, type ShiftId } from "../../duty/rules";
import type { Session } from "../auth";
import { auditLast, audit, guard, guardRead, type Sql } from "../db";
import { HttpError } from "../http";
import { fixOf } from "./request";
import { hospitalPlace, openShift, personById } from "./store";

const EAT = (t: string) => `to_char(${t} at time zone 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI')`;
/** True of a record whose person has a first phone that HR has not confirmed: what that phone recorded is confirmed with it. */
const NEW_PHONE = `exists (select 1 from duty_devices n where n.person_id = (a.data->>'personId')::int and n.revoked_at is null and n.status = 'new')`;
const waits = (flag: string, via: string) => `coalesce(a.data->>'${flag}' = 'true' and not (a.data->>'${via}' = 'phone' and ${NEW_PHONE}), false)`;
const IN_WAITS = waits("inToConfirm", "via"), OUT_WAITS = waits("outToConfirm", "outVia");
const CONFIRMED = `data = data - 'inToConfirm' - 'outToConfirm', updated_at = now()`;

export async function overview(s: Sql, u: Session) {
  const [, people, screens, candidates, wifi, phones, shifts] = (await s.transaction([
    guardRead(s, u),
    s.query(`select p.id, p.staff_no as "staffNo", p.name, p.role, p.area, p.shift, p.active, ${EAT("d.linked_at")} as "linkedAt", d.label as phone, d.status as "phoneStatus" from duty_people p left join duty_devices d on d.person_id = p.id and d.revoked_at is null and d.status <> 'waiting' order by p.staff_no`),
    s.query(`select id, name, ${EAT("seen_at")} as "seenAt" from duty_screens where revoked_at is null order by id`),
    s.query(
      `select 'staff' as source, id as "sourceId", data->>'name' as name, coalesce(data->>'role', '') as role from staff t where coalesce(data->>'status', '') <> 'Inactive' and not exists (select 1 from duty_people p where p.source = 'staff' and p.source_id = t.id)
       union all select 'nurses', id, data->>'name', 'Nurse' from nurses t where not exists (select 1 from duty_people p where p.source = 'nurses' and p.source_id = t.id)
       union all select 'doctors', id, data->>'name', 'Doctor' from doctors t where coalesce(data->>'status', '') <> 'Inactive' and not exists (select 1 from duty_people p where p.source = 'doctors' and p.source_id = t.id)
       order by 3`,
    ),
    s.query(`select value from app_config where key = 'duty_wifi'`),
    s.query(
      `select d.id, d.status, p.staff_no as "staffNo", p.name, d.label, ${EAT("d.linked_at")} as "linkedAt",
         (select count(*)::int from attendance a where a.data->>'personId' = p.id::text and ((a.data->>'via' = 'phone' and a.data->>'inToConfirm' = 'true') or (a.data->>'outVia' = 'phone' and a.data->>'outToConfirm' = 'true'))) as records,
         (select coalesce(o.label, 'Phone') from duty_devices o where o.person_id = p.id and o.id <> d.id and o.revoked_at is null and o.status <> 'waiting') as current
       from duty_devices d join duty_people p on p.id = d.person_id where d.revoked_at is null and d.status in ('new', 'waiting') and p.active order by d.linked_at`,
    ),
    s.query(
      `select a.id, a.data->>'staffNo' as "staffNo", a.data->>'name' as name, a.data->>'date' as date, a.data->>'checkIn' as "checkIn", a.data->>'checkOut' as "checkOut", a.data->>'note' as note, coalesce(a.data->>'early' = 'true', false) as early, ${IN_WAITS} as "inWaits", ${OUT_WAITS} as "outWaits"
       from attendance a where ${IN_WAITS} or ${OUT_WAITS} order by a.id`,
    ),
  ])) as any[];
  return { people, screens, candidates, wifi: wifi[0]?.value !== "off", place: await hospitalPlace(s), pending: { phones, shifts } };
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");
const idOf = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Choose a person first.");
  return n;
};
function details(b: Record<string, unknown>) {
  const name = text(b.name, 80), role = text(b.role, 60), area = text(b.area, 20), shift = text(b.shift, 10) as ShiftId;
  if (name.length < 3) throw new HttpError(400, "Enter the person's full name.");
  if (!AREAS.some((a) => a.id === area)) throw new HttpError(400, "Choose where they work.");
  if (!SHIFT_IDS.includes(shift)) throw new HttpError(400, "Choose their shift.");
  return { name, role, area, shift };
}
/** One change, refused unless the administrator is still signed in, and written in the audit trail. */
const write = (s: Sql, u: Session, action: string, collection: string, recordId: number | string, ...queries: any[]) =>
  s.transaction([guard(s, u), ...queries, audit(s, u.email, action, collection, recordId)]) as Promise<any[]>;
const person = (s: Sql, u: Session, action: string, id: number, ...queries: any[]) => write(s, u, action, "dutyPeople", id, ...queries);

/** A phone HR has still to decide about. */
async function pendingPhone(s: Sql, id: number) {
  const [row] = (await s.query(
    `select d.id, d.status, d.person_id as "personId", (extract(epoch from d.linked_at) * 1000)::bigint as at from duty_devices d join duty_people p on p.id = d.person_id where d.id = $1 and d.revoked_at is null and d.status in ('new', 'waiting') and p.active`,
    [id],
  )) as { id: number; status: "new" | "waiting"; personId: number; at: string }[];
  if (!row) throw new HttpError(404, "That phone is no longer waiting. Refresh the page.");
  return row;
}
/**
 * Takes back a check out. The person is on duty again, unless they have checked in since: then the old
 * shift is left as one with no check out.
 */
const takeBackOut = (s: Sql, where: string, params: unknown[]) =>
  s.query(
    `update attendance a set data = case
       when exists (select 1 from attendance o where o.data->>'personId' = a.data->>'personId' and o.id <> a.id and (o.data->>'outAt' is null or (o.data->>'inAt')::timestamptz > (a.data->>'inAt')::timestamptz))
       then (a.data - 'outToConfirm' - 'early') || jsonb_build_object('outAt', a.data->>'inAt', 'checkOut', 'Not recorded', 'outVia', 'missed')
       else (a.data - 'outToConfirm' - 'early' - 'outVia' - 'note') || jsonb_build_object('outAt', null, 'checkOut', '')
     end, updated_at = now() where ${where}`,
    params,
  );
/** An entry still waiting, from the screen or from a phone that is gone. */
async function pendingShift(s: Sql, id: number) {
  const [row] = (await s.query(`select ${IN_WAITS} as "inWaits", ${OUT_WAITS} as "outWaits" from attendance a where a.id = $1`, [id])) as { inWaits: boolean; outWaits: boolean }[];
  if (!row || !(row.inWaits || row.outWaits)) throw new HttpError(404, "That entry is no longer waiting. Refresh the page.");
  return row;
}

type Op = (s: Sql, u: Session, b: Record<string, unknown>) => Promise<Record<string, unknown>>;

export const OPS: Record<string, Op> = {
  async add(s, u, b) {
    const staffNo = text(b.staffNo, 4), d = details(b);
    const source = ["staff", "nurses", "doctors"].includes(b.source as string) ? (b.source as string) : null;
    if (!STAFF_NO.test(staffNo)) throw new HttpError(400, "A staff number is four digits.");
    const taken = (await s.query(`select name from duty_people where staff_no = $1`, [staffNo])) as { name: string }[];
    if (taken.length) throw new HttpError(409, `Staff number ${staffNo} already belongs to ${taken[0].name}.`);
    const [, added] = (await s.transaction([
      guard(s, u),
      s.query(`insert into duty_people (staff_no, name, role, area, shift, source, source_id) values ($1, $2, $3, $4, $5, $6, $7) returning id`, [staffNo, d.name, d.role, d.area, d.shift, source, source ? idOf(b.sourceId) : null]),
      auditLast(s, u.email, "duty.add", "dutyPeople", "duty_people"),
    ])) as any[];
    return { id: added[0].id };
  },
  async update(s, u, b) {
    const id = idOf(b.id), d = details(b);
    await person(s, u, "duty.update", id, s.query(`update duty_people set name = $2, role = $3, area = $4, shift = $5 where id = $1`, [id, d.name, d.role, d.area, d.shift]));
    return {};
  },
  /** Switching someone off also ends their phone links. */
  async active(s, u, b) {
    const id = idOf(b.id), on = b.active === true;
    await person(s, u, on ? "duty.on" : "duty.off", id,
      s.query(`update duty_people set active = $2 where id = $1`, [id, on]),
      ...(on ? [] : [s.query(`update duty_devices set revoked_at = now() where person_id = $1 and revoked_at is null`, [id])]));
    return {};
  },
  /** For a lost or changed phone. The next scan links whichever phone they hold. */
  async unlink(s, u, b) {
    const id = idOf(b.id);
    await person(s, u, "duty.phone.unlink", id, s.query(`update duty_devices set revoked_at = now() where person_id = $1 and revoked_at is null`, [id]));
    return {};
  },
  /** A first phone: everything it recorded is confirmed. A second one: it takes over, and the arrival it noted counts. */
  async approvePhone(s, u, b) {
    const d = await pendingPhone(s, idOf(b.id));
    const approve = s.query(`update duty_devices set status = 'ok' where id = $1`, [d.id]);
    if (d.status === "new") {
      await person(s, u, "duty.phone.approve", d.personId, approve,
        s.query(`update attendance set data = data - 'inToConfirm', updated_at = now() where data->>'personId' = $1::text and data->>'via' = 'phone' and data ? 'inToConfirm'`, [d.personId]),
        s.query(`update attendance set data = data - 'outToConfirm', updated_at = now() where data->>'personId' = $1::text and data->>'outVia' = 'phone' and data ? 'outToConfirm'`, [d.personId]));
      return {};
    }
    const who = await personById(s, d.personId);
    if (!who) throw new HttpError(404, "That person is switched off or no longer listed.");
    await person(s, u, "duty.phone.approve", d.personId,
      s.query(`update duty_devices set revoked_at = now() where person_id = $1 and revoked_at is null and id <> $2`, [d.personId, d.id]),
      approve,
      openShift(s, who, "phone", Number(d.at), false, true));
    return {};
  },
  /** A phone that should not be there. What only a first phone recorded goes with it. */
  async removePhone(s, u, b) {
    const d = await pendingPhone(s, idOf(b.id));
    await person(s, u, "duty.phone.remove", d.personId,
      s.query(`update duty_devices set revoked_at = now() where id = $1`, [d.id]),
      ...(d.status === "new" ? [
        s.query(`delete from attendance where data->>'personId' = $1::text and data->>'via' = 'phone' and data->>'inToConfirm' = 'true'`, [d.personId]),
        takeBackOut(s, `a.data->>'personId' = $1::text and a.data->>'outVia' = 'phone' and a.data->>'outToConfirm' = 'true'`, [d.personId]),
      ] : []));
    return {};
  },
  async confirmShift(s, u, b) {
    const id = idOf(b.id);
    await pendingShift(s, id);
    await write(s, u, "duty.shift.confirm", "attendance", id, s.query(`update attendance set ${CONFIRMED} where id = $1`, [id]));
    return {};
  },
  async confirmAll(s, u) {
    await write(s, u, "duty.shift.confirm", "attendance", "all", s.query(`update attendance a set ${CONFIRMED} where ${IN_WAITS} or ${OUT_WAITS}`));
    return {};
  },
  /** A wrong entry. A wrong check in removes the shift; a wrong check out puts the person back on duty. */
  async removeShift(s, u, b) {
    const id = idOf(b.id);
    const row = await pendingShift(s, id);
    await write(s, u, "duty.shift.remove", "attendance", id,
      row.inWaits ? s.query(`delete from attendance where id = $1`, [id]) : takeBackOut(s, `a.id = $1`, [id]));
    return {};
  },
  /** Sent by an administrator's phone while it stands at the entrance. */
  async place(s, u, b) {
    const fix = fixOf(b);
    if (fix.accuracy > 100) throw new HttpError(400, "The phone is not sure enough where it is. Stand near a window and try again.");
    await write(s, u, "duty.place", "app_config", "duty_place",
      s.query(`insert into app_config (key, value) values ('duty_place', $1) on conflict (key) do update set value = $1, updated_at = now()`, [JSON.stringify({ lat: fix.lat, lng: fix.lng, accuracy: Math.round(fix.accuracy) })]));
    return {};
  },
  async removeScreen(s, u, b) {
    const id = idOf(b.id);
    await person(s, u, "duty.screen.remove", id, s.query(`update duty_screens set revoked_at = now() where id = $1`, [id]));
    return {};
  },
  async wifi(s, u, b) {
    const value = b.on === false ? "off" : "on";
    await write(s, u, `duty.wifi.${value}`, "app_config", "duty_wifi",
      s.query(`insert into app_config (key, value) values ('duty_wifi', $1) on conflict (key) do update set value = $1, updated_at = now()`, [value]));
    return {};
  },
};
