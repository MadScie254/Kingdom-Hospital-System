import { ROLES, ROLE_LABEL, type Role } from "./access";
import { group } from "./format";
import type { Sheet } from "./xlsx";

/**
 * The audit trail. Every change anyone makes has its line, written in the same transaction, and the database keeps what
 * each changed record held before and after. Signing in and out, opening a patient's record and downloading a file have
 * lines too. No line can be changed or deleted, and each is sealed to the one before it (see db/schema.sql).
 * The administrator reads all of it. Accounts read the entries about money. Nobody else reads any.
 */
export type AuditEntry = {
  id: number;
  /** Nairobi time, as YYYY-MM-DDTHH:MM:SS. The database works it out, so every device agrees. */
  at: string;
  /** The email of whoever did it, or SHA for an update that came from SHA. */
  actor: string;
  actorName: string | null;
  actorRole: string | null;
  action: string;
  collection: string | null;
  recordId: string | null;
  /** The screen a file was opened on, the name of a downloaded file, or where a sign-in came from. */
  detail?: string | null;
  /** The records changed in the same step, each with what it held before and after. */
  changes?: AuditChange[];
};

export type AuditChange = { collection: string; recordId: string; op: "create" | "update" | "delete"; before: Record<string, unknown> | null; after: Record<string, unknown> | null };

export type AreaKey = "money" | "care" | "access" | "other";
export const AREA_KEYS: AreaKey[] = ["money", "care", "access", "other"];
export const AREA_LABEL: Record<AreaKey, string> = { money: "Money", care: "Patients and care", access: "Staff and access", other: "Other" };

/** The collections in each area. Anything not listed here, and an entry with no collection, is Other. */
export const AREAS: Record<Exclude<AreaKey, "other">, { collections: readonly string[] }> = {
  money: { collections: ["invoices", "payments", "cashups", "expenses", "services", "pharmacySales", "shaClaims"] },
  care: { collections: ["patients", "visits", "appointments", "emergencies", "prescriptions", "labOrders", "beds", "admissions", "ambulances", "bookings", "dental", "documents", "imaging", "plans"] },
  access: { collections: ["app_users", "app_config", "session"] },
};
const AREA_OF = new Map<string, AreaKey>(Object.entries(AREAS).flatMap(([k, d]) => d.collections.map((c) => [c, k as AreaKey] as const)));
export const areaOf = (collection: string | null | undefined): AreaKey => AREA_OF.get(String(collection ?? "")) ?? "other";

/** What each role may read: everything, only the entries about money, or nothing. */
export const auditScope = (role: string | undefined): "all" | "money" | null => (role === "admin" ? "all" : role === "accounts" ? "money" : null);
export const AUDIT_ROLES: Role[] = ["admin", "accounts"];

/** What a person calls each kind of record. */
export const NOUN: Record<string, string> = {
  settings: "hospital setting", departments: "department", doctors: "doctor", nurses: "nurse", staff: "staff member", patients: "patient",
  visits: "visit", appointments: "appointment", emergencies: "emergency case", prescriptions: "prescription", medicines: "medicine",
  inventory: "stock item", labCatalog: "lab test", labOrders: "lab request", beds: "bed", admissions: "admission", services: "service item",
  invoices: "invoice", payments: "payment", cashups: "cash-up", expenses: "expense", pharmacySales: "pharmacy sale", ambulances: "ambulance",
  bookings: "ambulance booking", dental: "dental examination", shaClaims: "SHA claim", holidays: "holiday", schedules: "doctor schedule",
  symptoms: "symptom", diagnoses: "diagnosis", treatments: "treatment", advice: "advice entry", documents: "document", templates: "template",
  imaging: "imaging request", plans: "treatment plan", attendance: "attendance record", app_users: "staff account", app_config: "setting",
};
const withArticle = (noun: string) => (/^(SHA|[aeiou])/i.test(noun) ? "an " : "a ") + noun;
const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const spelled = (action: string) => sentence(action.replace(/[._]+/g, " ").trim());

const SAYS: Record<string, string> = {
  "invoice.create": "Created an invoice",
  "invoice.update": "Changed an invoice",
  "payment.record": "Recorded a payment",
  "cashup.close": "Closed a cash-up",
  "cashup.approve": "Approved a cash-up",
  "admission.admit": "Admitted a patient to a bed",
  "admission.transfer": "Moved a patient to another bed",
  "admission.discharge": "Discharged a patient",
  "pharmacy.sale": "Made a pharmacy sale",
  "user.create": "Created a staff account",
  "user.approve": "Approved a staff account",
  "user.decline": "Declined a staff account request",
  "user.reset_password": "Sent a new temporary password",
  "user.reset_by_email": "Reset a password with an email link",
  "signup.request": "Asked for a staff account",
  "mail.config": "Changed the email settings",
  "user.change_password": "Changed their password",
  "session.login": "Signed in",
  "session.logout": "Signed out",
  "session.failed": "Failed to sign in: wrong email or password",
  "session.locked": "Was locked out after too many failed sign-ins",
  "session.refused": "Tried to sign in while not allowed to",
  "patient.view": "Opened a patient's record",
  "data.read": "Opened the system and loaded its records",
  "data.export": "Downloaded a file",
  "data.backup": "Made a backup",
  "data.restore": "Restored the database from a backup",
  "data.clear": "Cleared the records",
  "data.seed": "Loaded sample records",
  "hie.authorize": "Started an SHA authorisation",
  "hie.visit.start": "Started an SHA visit",
  "hie.emergency.create": "Opened an SHA emergency claim",
  "hie.callback.claim": "SHA sent a status update on a claim",
  "hie.callback.preauth": "SHA sent a status update on a pre-authorisation",
  "hie.callback.authorization": "SHA sent a status update on an authorisation",
};

/** One plain sentence for an entry. An action nobody wrote a sentence for is spelled out, never hidden. */
export function describeAudit(e: Pick<AuditEntry, "action" | "collection">): string {
  const action = String(e.action ?? "").trim();
  if (!action) return "Unknown action";
  if (SAYS[action]) return SAYS[action];
  const noun = NOUN[e.collection ?? ""] ?? "record";
  if (action === "create") return `Added ${withArticle(noun)}`;
  if (action === "update") return `Changed ${withArticle(noun)}`;
  if (action === "delete") return `Deleted ${withArticle(noun)}`;
  if (action.startsWith("user.")) return "Changed a staff account";
  if (action.startsWith("hie.")) return `SHA: ${spelled(action.slice(4)).toLowerCase()}`;
  return spelled(action);
}

/** Who did it: the name with the email and role under it, or the email alone for someone no longer on the staff list. */
export function actorLabel(e: Pick<AuditEntry, "actor" | "actorName" | "actorRole">): { name: string; sub: string } {
  if (e.actor === "SHA") return { name: "SHA", sub: "Sent automatically" };
  if (!e.actorName) return { name: e.actor, sub: "" };
  const role = (ROLES as readonly string[]).includes(String(e.actorRole)) ? ROLE_LABEL[e.actorRole as Role] : "";
  return { name: e.actorName, sub: [e.actor, role].filter(Boolean).join(", ") };
}

/**
 * Which record an entry is about, and a page for it where there is one. A page address is only ever made from a number or
 * from an invoice or cash-up code, never from other text.
 */
export function recordRef(e: Pick<AuditEntry, "action" | "collection" | "recordId">): { text: string; href: string | null } {
  const id = String(e.recordId ?? "").trim();
  const plain = (text: string) => ({ text, href: null });
  if (!id || e.collection === "session") return plain("");
  const number = /^\d+$/.test(id);
  if (e.action === "pharmacy.sale" && number) return plain(`${id} ${id === "1" ? "item" : "items"}`);
  if (e.action === "admission.admit" && number) return plain(`Bed ${id}`);
  if (e.collection === "admissions" && number) return plain(`Admission ${id}`);
  if (e.collection === "invoices" && /^INV\d+$/.test(id)) return { text: id, href: `/billing/${id}` };
  if (e.collection === "cashups" && /^CU\d+$/.test(id)) return { text: id, href: `/billing/cash-up/${id}` };
  if (e.collection === "patients" && number) return { text: `Patient ${id}`, href: `/patients/${id}` };
  if (e.collection === "app_users" && number) return plain(`Account ${id}`);
  if (number && e.collection && NOUN[e.collection]) return plain(`${sentence(NOUN[e.collection])} ${id}`);
  return plain(id);
}

/** The list grouped under its days, in the order it came. A day that returns after another day is a new group. */
export function groupByDay(entries: AuditEntry[]): { date: string; entries: AuditEntry[] }[] {
  const out: { date: string; entries: AuditEntry[] }[] = [];
  for (const e of entries) {
    const date = e.at.slice(0, 10), last = out[out.length - 1];
    if (last && last.date === date) last.entries.push(e);
    else out.push({ date, entries: [e] });
  }
  return out;
}

const SHOWN = 300;
const isEmpty = (v: unknown) => v === null || v === undefined || v === "";
const fieldLabel = (key: string) => sentence(key.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase());
function valueText(v: unknown): string {
  if (isEmpty(v)) return "empty";
  const omitted = (v as { omitted?: unknown }).omitted;
  if (typeof omitted === "number") return `large value, ${omitted} characters`;
  const text = typeof v === "object" ? JSON.stringify(v) : String(v);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
}

/** One change, field by field. An update shows both values; a new or deleted record lists what it holds. */
export function changeLines(c: AuditChange): { field: string; before: string | null; after: string | null }[] {
  const held = c.after ?? c.before ?? {};
  return Object.keys(held)
    .filter((key) => c.op === "update" || !isEmpty(held[key]))
    .map((key) => ({ field: fieldLabel(key), before: c.before ? valueText(c.before[key]) : null, after: c.after ? valueText(c.after[key]) : null }));
}

/** "Patient 5": the record a change belongs to. */
export const changeTitle = (c: Pick<AuditChange, "collection" | "recordId">) => `${sentence(NOUN[c.collection] ?? "record")} ${c.recordId}`;

const changeSummary = (changes: AuditChange[] = []) =>
  changes
    .map((c) => `${changeTitle(c)}: ${changeLines(c).map((l) => (c.op === "update" ? `${l.field} ${l.before} → ${l.after}` : `${l.field} ${l.after ?? l.before}`)).join("; ")}`)
    .join(" | ")
    .slice(0, 2000);

export type Integrity = { entries: { checked: number; bad: number | null }; changes: { checked: number; bad: number | null } };

/** What the integrity check found, in words. `bad` is a line's place in the chain, or 0 for one that was never sealed. */
export function integrityMessage(i: Integrity): { ok: boolean; text: string } {
  const count = (n: number, one: string, many: string) => `${group(n, 0)} ${n === 1 ? one : many}`;
  const broken = (bad: number, what: string) =>
    bad === 0 ? `A ${what} was added without a seal.` : `The first that no longer matches its seal is ${what === "line" ? `line ${group(bad, 0)} of the trail` : `record change ${group(bad, 0)}`}.`;
  const found = [i.entries.bad === null ? "" : broken(i.entries.bad, "line"), i.changes.bad === null ? "" : broken(i.changes.bad, "record change")].filter(Boolean);
  if (found.length) return { ok: false, text: `The audit trail has been altered. ${found.join(" ")} Compare it with the nightly backups.` };
  return { ok: true, text: `All ${count(i.entries.checked, "line", "lines")} and ${count(i.changes.checked, "record change", "record changes")} still match their seals.` };
}

/** The workbook for the accountant: one row per entry, with the sentence and the code behind it. */
export function auditSheets(entries: AuditEntry[], o: { title: string; generated: string; note: string }): Sheet[] {
  return [{
    title: o.title, name: "Audit trail",
    subtitle: [o.note, `Prepared ${o.generated}.`].filter(Boolean).join(" "),
    columns: [
      { header: "Date", key: "date", type: "date" }, { header: "Time", key: "time" }, { header: "Who", key: "who", width: 24 },
      { header: "Email", key: "email", width: 30 }, { header: "Role", key: "role" }, { header: "What", key: "what", width: 42 },
      { header: "Area", key: "area", width: 18 }, { header: "Record", key: "record", width: 18 }, { header: "What changed", key: "changed", width: 60 },
      { header: "Detail", key: "detail", width: 30 }, { header: "Action code", key: "code", width: 24 },
    ],
    rows: entries.map((e) => {
      const who = actorLabel(e);
      return {
        date: e.at.slice(0, 10), time: e.at.slice(11, 16), who: who.name, email: e.actor.includes("@") ? e.actor : "",
        role: (ROLES as readonly string[]).includes(String(e.actorRole)) ? ROLE_LABEL[e.actorRole as Role] : "",
        what: describeAudit(e), area: AREA_LABEL[areaOf(e.collection)], record: recordRef(e).text, changed: changeSummary(e.changes), detail: e.detail || "", code: e.action,
      };
    }),
  }];
}
