/** Small things the check in routes share. */
import { NOTE_MAX, firstName } from "../../duty/rules";
import { HttpError } from "../http";
import type { Person } from "./store";

/** Writes must carry the app's own header, which a form on another site cannot send. */
export function requireApp(req: Request) {
  if (req.headers.get("x-requested-with") !== "kh") throw new HttpError(403, "Request blocked.");
}
/** What a phone or screen is told about the person. */
export const publicPerson = (p: Person) => ({ staffNo: p.staffNo, name: p.name, first: firstName(p.name), role: p.role, area: p.area, shift: p.shift });
export type PublicPerson = ReturnType<typeof publicPerson>;

export const cleanNote = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, NOTE_MAX) : "");

export function phoneName(userAgent: string | null): string {
  const ua = userAgent || "";
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : "Computer";
}
