/** What Human resources does: staff numbers, setup codes, phones and entrance screens. Administrator only. */
import { AREAS, SHIFT_IDS, STAFF_NO, type ShiftId } from "../../duty/rules";
import type { Session } from "../auth";
import { auditLast, audit, guard, guardRead, type Sql } from "../db";
import { HttpError } from "../http";
import { newSetupCode } from "./tokens";

export async function overview(s: Sql, u: Session) {
  const [, people, screens, candidates, wifi] = (await s.transaction([
    guardRead(s, u),
    s.query(`select p.id, p.staff_no as "staffNo", p.name, p.role, p.area, p.shift, p.active, p.pin_hash is not null as "hasPin", to_char(d.linked_at at time zone 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI') as "linkedAt", d.label as phone, exists (select 1 from duty_codes c where c.person_id = p.id and c.used_at is null and c.expires_at > now()) as "codeWaiting" from duty_people p left join duty_devices d on d.person_id = p.id and d.revoked_at is null order by p.staff_no`),
    s.query(`select id, name, to_char(seen_at at time zone 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI') as "seenAt" from duty_screens where revoked_at is null order by id`),
    s.query(
      `select 'staff' as source, id as "sourceId", data->>'name' as name, coalesce(data->>'role', '') as role from staff t where coalesce(data->>'status', '') <> 'Inactive' and not exists (select 1 from duty_people p where p.source = 'staff' and p.source_id = t.id)
       union all select 'nurses', id, data->>'name', 'Nurse' from nurses t where not exists (select 1 from duty_people p where p.source = 'nurses' and p.source_id = t.id)
       union all select 'doctors', id, data->>'name', 'Doctor' from doctors t where coalesce(data->>'status', '') <> 'Inactive' and not exists (select 1 from duty_people p where p.source = 'doctors' and p.source_id = t.id)
       order by 3`,
    ),
    s.query(`select value from app_config where key = 'duty_wifi'`),
  ])) as any[];
  return { people, screens, candidates, wifi: wifi[0]?.value !== "off" };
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
const write = (s: Sql, u: Session, action: string, recordId: number | string, ...queries: any[]) =>
  s.transaction([guard(s, u), ...queries, audit(s, u.email, action, "dutyPeople", recordId)]) as Promise<any[]>;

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
    await write(s, u, "duty.update", id, s.query(`update duty_people set name = $2, role = $3, area = $4, shift = $5 where id = $1`, [id, d.name, d.role, d.area, d.shift]));
    return {};
  },
  /** Switching someone off also ends their phone link and any code waiting for them. */
  async active(s, u, b) {
    const id = idOf(b.id), on = b.active === true;
    await write(s, u, on ? "duty.on" : "duty.off", id,
      s.query(`update duty_people set active = $2 where id = $1`, [id, on]),
      ...(on ? [] : [
        s.query(`update duty_devices set revoked_at = now() where person_id = $1 and revoked_at is null`, [id]),
        s.query(`update duty_codes set used_at = now() where person_id = $1 and used_at is null`, [id]),
      ]));
    return {};
  },
  /** A new code replaces any earlier one. It is shown once, to be handed to the person. */
  async code(s, u, b) {
    const id = idOf(b.id), code = newSetupCode();
    const found = (await s.query(`select 1 from duty_people where id = $1 and active`, [id])) as unknown[];
    if (!found.length) throw new HttpError(404, "That person is switched off or no longer listed.");
    await write(s, u, "duty.code", id,
      s.query(`update duty_codes set used_at = now() where person_id = $1 and used_at is null`, [id]),
      s.query(`insert into duty_codes (person_id, code_hash, expires_at) values ($1, crypt($2, gen_salt('bf', 8)), now() + interval '48 hours')`, [id, code]));
    return { code };
  },
  async unlink(s, u, b) {
    const id = idOf(b.id);
    await write(s, u, "duty.phone.unlink", id, s.query(`update duty_devices set revoked_at = now() where person_id = $1 and revoked_at is null`, [id]));
    return {};
  },
  async clearPin(s, u, b) {
    const id = idOf(b.id);
    await write(s, u, "duty.pin.clear", id, s.query(`update duty_people set pin_hash = null where id = $1`, [id]));
    return {};
  },
  async removeScreen(s, u, b) {
    const id = idOf(b.id);
    await write(s, u, "duty.screen.remove", id, s.query(`update duty_screens set revoked_at = now() where id = $1`, [id]));
    return {};
  },
  async wifi(s, u, b) {
    const value = b.on === false ? "off" : "on";
    await write(s, u, `duty.wifi.${value}`, "duty_wifi",
      s.query(`insert into app_config (key, value) values ('duty_wifi', $1) on conflict (key) do update set value = $1, updated_at = now()`, [value]));
    return {};
  },
};
