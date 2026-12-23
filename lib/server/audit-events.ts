import { canRead, type Role } from "../access";
import { stamped, type Sql } from "./db";
import { HttpError } from "./http";

/** Lines for what is not a change to a record: signing in and out, opening a patient's file, downloading a file. */
export type AuditEvent = { actor: string; action: string; collection?: string | null; recordId?: string | number | null; detail?: string | null };

/** The caller's address as Cloudflare saw it. Other headers can be written by anyone, so they are not used. */
export const ipOf = (req: Request) => (req.headers.get("cf-connecting-ip") || "").slice(0, 60);
/** An email as typed into a sign-in form, made safe to keep. */
export const cleanWho = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, "").trim().toLowerCase().slice(0, 200) || "unknown";

/** With `onceInMinutes`, the same person, action, record and detail are written at most once in that time. */
export function eventSql(e: AuditEvent, onceInMinutes?: number): { text: string; params: unknown[] } {
  const params: unknown[] = [e.actor, e.action, e.collection ?? null, e.recordId == null ? null : String(e.recordId), e.detail ?? null];
  const insert = `insert into audit_log (actor, action, collection, record_id, detail)`;
  const values = `$1::text, $2::text, $3::text, $4::text, $5::text`;
  if (!onceInMinutes) return { text: `${insert} values (${values})`, params };
  return {
    text: `${insert} select ${values} where not exists (select 1 from audit_log where actor = $1::text and action = $2::text and record_id is not distinct from $4::text and detail is not distinct from $5::text and at > now() - make_interval(mins => $6::int))`,
    params: [...params, onceInMinutes],
  };
}

/** Writes an event. A failure is reported and not thrown: nobody is locked out, or refused a file, because of it. */
export async function logEvent(s: Sql, e: AuditEvent, opts: { onceInMinutes?: number } = {}): Promise<boolean> {
  const { text, params } = eventSql(e, opts.onceInMinutes);
  try {
    // for a line written once in a while, the trail's lock comes first, so two reports arriving together see each other
    await (opts.onceInMinutes ? stamped(s, e.actor) : s).query(text, params);
    return true;
  } catch (err: any) {
    console.error(`audit event not written: ${e.action}: ${err?.message || err}`);
    return false;
  }
}

/** The screens that show one patient. */
export const PATIENT_SCREENS = ["file", "summary", "claim", "invoice", "lab report", "prescription"] as const;
export type PatientScreen = (typeof PATIENT_SCREENS)[number];

/** What a screen reports it has shown or handed over. The browser says so, so the role and every value are checked. */
export function parseAccess(body: Record<string, unknown>, role: string): { event: Omit<AuditEvent, "actor">; patientId: number | null; onceInMinutes: number } {
  const refuse = () => new HttpError(400, "Invalid request.");
  if (body.what === "patient") {
    if (!canRead(role as Role, "patients")) throw new HttpError(403, "Your role cannot open patient records.");
    const { patientId: id, screen } = body;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || !(PATIENT_SCREENS as readonly string[]).includes(String(screen))) throw refuse();
    return { event: { action: "patient.view", collection: "patients", recordId: id, detail: String(screen) }, patientId: id, onceInMinutes: 10 };
  }
  if (body.what === "export") {
    const file = body.file;
    if (typeof file !== "string" || !/^[^\u0000-\u001f\u007f]{1,120}$/.test(file)) throw refuse();
    return { event: { action: "data.export", collection: "session", detail: file }, patientId: null, onceInMinutes: 1 };
  }
  throw refuse();
}
