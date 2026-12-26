/** Small things the check in routes share. */
import { NOTE_MAX, firstName, type Fix } from "../../duty/rules";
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

/** Where a phone says it is. */
export function fixOf(b: { lat?: unknown; lng?: unknown; accuracy?: unknown }): Fix {
  const within = (v: unknown, min: number, max: number) => typeof v === "number" && v >= min && v <= max;
  if (!within(b.lat, -90, 90) || !within(b.lng, -180, 180) || !within(b.accuracy, 0, 100_000)) throw new HttpError(400, "The phone could not say where it is. Try again.");
  return { lat: b.lat as number, lng: b.lng as number, accuracy: b.accuracy as number };
}
