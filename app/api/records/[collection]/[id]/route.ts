import { deleteRecord, guard, rowOf, sql, updateRecord } from "@/lib/server/db";
import { canWrite } from "@/lib/access";
import { handle, HttpError, ok, readBody, requireUser } from "@/lib/server/http";
import { ACTION_ONLY, cleanData, parseCollection, requireFields } from "@/lib/server/policy";

type Ctx = { params: Promise<{ collection: string; id: string }> };
const idOf = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "Invalid record.");
  return n;
};

export const PATCH = handle<Ctx>(async (req, { params }) => {
  const p = await params;
  const c = parseCollection(p.collection);
  const u = await requireUser(req, { write: true });
  if (!canWrite(u.role, c)) throw new HttpError(403, "Your role cannot change this kind of record.");
  if (ACTION_ONLY.has(c)) throw new HttpError(403, "Use the billing screens to change invoices and payments.");
  const id = idOf(p.id);
  const data = cleanData(await readBody(req));
  requireFields(c, data, true);
  const s = sql();
  const [, rows] = await s.transaction([guard(s, u), updateRecord(s, c, id, data, u.email)]);
  if (!rows.length) throw new HttpError(404, "That record no longer exists.");
  return ok({ row: rowOf(rows[0] as any) });
});

export const DELETE = handle<Ctx>(async (req, { params }) => {
  const p = await params;
  const c = parseCollection(p.collection);
  const u = await requireUser(req, { write: true, admin: true });
  const id = idOf(p.id);
  const s = sql();
  if (c === "shaClaims") {
    const [row] = await s.query(`select data->>'source' as source from sha_claims where id = $1`, [id]);
    if (row?.source === "hie") throw new HttpError(403, "A claim that was started with SHA cannot be deleted. Close it from the claim page instead.");
  }
  const [, rows] = await s.transaction([guard(s, u), deleteRecord(s, c, id, u.email)]);
  if (!rows.length) throw new HttpError(404, "That record no longer exists.");
  return ok({ id });
});
