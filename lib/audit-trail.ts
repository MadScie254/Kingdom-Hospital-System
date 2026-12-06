import { ROLES, ROLE_LABEL, type Role } from "./access";
import type { Sheet } from "./xlsx";

/**
 * The audit trail. The server writes one line for every change anyone makes, in the same transaction as the change, so a
 * change that went through always has its line. A line says who, when, what was done and to which record. It does not keep
 * what the record looked like before or after, and looking at a record is not logged.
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
};

export type AreaKey = "money" | "care" | "access" | "other";
export const AREA_KEYS: AreaKey[] = ["money", "care", "access", "other"];
export const AREA_LABEL: Record<AreaKey, string> = { money: "Money", care: "Patients and care", access: "Staff and access", other: "Other" };

/** The collections in each area. Anything not listed here, and an entry with no collection, is Other. */
export const AREAS: Record<Exclude<AreaKey, "other">, { collections: readonly string[] }> = {
  money: { collections: ["invoices", "payments", "cashups", "expenses", "services", "pharmacySales", "shaClaims"] },
  care: { collections: ["patients", "visits", "appointments", "emergencies", "prescriptions", "labOrders", "beds", "admissions", "ambulances", "bookings", "dental", "documents", "imaging", "plans"] },
  access: { collections: ["app_users", "app_config"] },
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
  if (!id) return plain("");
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

/** The workbook for the accountant: one row per entry, with the sentence and the code behind it. */
export function auditSheets(entries: AuditEntry[], o: { title: string; generated: string; note: string }): Sheet[] {
  return [{
    title: o.title, name: "Audit trail",
    subtitle: [o.note, `Prepared ${o.generated}.`].filter(Boolean).join(" "),
    columns: [
      { header: "Date", key: "date", type: "date" }, { header: "Time", key: "time" }, { header: "Who", key: "who", width: 24 },
      { header: "Email", key: "email", width: 30 }, { header: "Role", key: "role" }, { header: "What", key: "what", width: 42 },
      { header: "Area", key: "area", width: 18 }, { header: "Record", key: "record", width: 18 }, { header: "Action code", key: "code", width: 24 },
    ],
    rows: entries.map((e) => {
      const who = actorLabel(e);
      return {
        date: e.at.slice(0, 10), time: e.at.slice(11, 16), who: who.name, email: e.actor.includes("@") ? e.actor : "",
        role: (ROLES as readonly string[]).includes(String(e.actorRole)) ? ROLE_LABEL[e.actorRole as Role] : "",
        what: describeAudit(e), area: AREA_LABEL[areaOf(e.collection)], record: recordRef(e).text, code: e.action,
      };
    }),
  }];
}
