/**
 * The facts staff check in is built on: areas, shifts and Nairobi time. It has no imports, so the screens,
 * the server and the tests all use the same file.
 */

export type ShiftId = "day" | "night" | "office";

export const SHIFTS: Record<ShiftId, { from: number; to: number; name: string }> = {
  day: { from: 7, to: 19, name: "Day shift" },
  night: { from: 19, to: 7, name: "Night shift" },
  office: { from: 8, to: 17, name: "Office hours" },
};
export const SHIFT_IDS = Object.keys(SHIFTS) as ShiftId[];

/** `from` and `to` are the hours the area is open. `cover` means an empty open area is shown in red. */
export type Area = { id: string; name: string; from: number; to: number; cover: boolean };

/** Inner ring first. Change the hours here if the hospital's differ. */
export const AREAS: Area[] = [
  { id: "eye", name: "Eye clinic", from: 8, to: 17, cover: true },
  { id: "theatre", name: "Theatre", from: 8, to: 17, cover: true },
  { id: "dental", name: "Dental", from: 8, to: 17, cover: true },
  { id: "outpatient", name: "Outpatient", from: 0, to: 24, cover: true },
  { id: "wards", name: "Wards", from: 0, to: 24, cover: true },
  { id: "reception", name: "Reception", from: 0, to: 24, cover: true },
  { id: "lab", name: "Laboratory", from: 0, to: 24, cover: true },
  { id: "pharmacy", name: "Pharmacy", from: 0, to: 24, cover: true },
  { id: "office", name: "Administration", from: 8, to: 17, cover: false },
  { id: "support", name: "Support", from: 0, to: 24, cover: false },
];
export const areaName = (id: string) => AREAS.find((a) => a.id === id)?.name ?? id;

export const STAFF_NO = /^\d{4}$/;
export const NOTE_MAX = 160;
/** A shift still open after this long was never checked out of. It no longer counts as on duty. */
export const STALE_HOURS = 16;
export const LATE_MINUTES = 10;
/** Leaving more than this long before the shift ends is marked early. */
export const EARLY_MINUTES = 10;
/** How long one code stays on the entrance screen. */
export const QR_SECONDS = 30;
/** How long a code still works after it was on screen, and then the pass it gives. Slow phones need the time. */
export const SCAN_SECONDS = 300;
/** A scan this soon after checking out does not check in again by itself. */
export const RECHECK_MINUTES = 60;
/** How long a phone can take back a check in it has just made. */
export const UNDO_MINUTES = 10;
/** A phone away from the screen's network counts within this many metres of the hospital. */
export const PLACE_METRES = 200;
/** Of the error a phone reports for itself, up to this much is allowed for. Worse than the second figure says nothing. */
const PLACE_DOUBT = 100, PLACE_VAGUE = 500;

const HOUR = 36e5, DAY = 864e5, ZONE = 3 * HOUR; // Nairobi is UTC+3 all year

export const midnight = (t: number) => t - ((t + ZONE) % DAY);
export const hourOf = (t: number) => ((t + ZONE) % DAY) / HOUR;

/** The scheduled shift a check in at `t` belongs to: the latest one that starts no more than four hours after `t`. */
export function shiftAt(shift: ShiftId, t: number): { start: number; end: number } {
  const s = SHIFTS[shift];
  let start = midnight(t) + DAY + s.from * HOUR;
  while (start > t + 4 * HOUR) start -= DAY;
  return { start, end: start + ((s.to - s.from + 24) % 24) * HOUR };
}

/** Minutes late, or 0. Arriving after the shift has ended is extra work, not lateness. */
export function lateBy(shift: ShiftId, t: number): number {
  const { start, end } = shiftAt(shift, t);
  return t < end && t - start > LATE_MINUTES * 6e4 ? Math.round((t - start) / 6e4) : 0;
}

/** Whether leaving at `outAt` was before the end of the shift checked in for at `inAt`. */
export function leftEarly(shift: ShiftId, inAt: number, outAt: number): boolean {
  const { end } = shiftAt(shift, inAt);
  return inAt < end && end - outAt > EARLY_MINUTES * 6e4;
}

/** A scan checks in by itself, except for someone on duty or someone who has only just left. */
export const autoCheckIn = (s: { onDuty: boolean; inAt: string | null; outAt: string | null }, now: number) =>
  !s.onDuty && !(s.outAt && now - Date.parse(s.outAt) < RECHECK_MINUTES * 6e4);

export type Place = { lat: number; lng: number };
export type Fix = Place & { accuracy: number };
/** Metres over the ground between two points. */
export function metresBetween(a: Place, b: Place): number {
  const rad = Math.PI / 180, lat = (b.lat - a.lat) * rad, lng = (b.lng - a.lng) * rad;
  const h = Math.sin(lat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(lng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
export const atHospital = (place: Place, fix: Fix) =>
  fix.accuracy <= PLACE_VAGUE && metresBetween(place, fix) <= PLACE_METRES + Math.min(fix.accuracy, PLACE_DOUBT);

const parts = (t: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "Africa/Nairobi" }).format(t);
export const clock = (t: number) => parts(t, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const longDate = (t: number) => parts(t, { weekday: "long", day: "numeric", month: "long" });

export const duration = (ms: number) => {
  const minutes = Math.max(0, Math.round(ms / 6e4));
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
export const lateText = (minutes: number) =>
  !minutes ? "On time." : minutes < 60 ? `${minutes} minutes after your shift started.` : `${Math.floor(minutes / 60)} h ${minutes % 60} min after your shift started.`;

export function greeting(t: number): string {
  const h = hourOf(t);
  return h >= 4 && h < 12 ? "Good morning" : h >= 12 && h < 17 ? "Good afternoon" : "Good evening";
}

/** "Dr. Amos Kiplagat" is greeted as Amos. */
export const firstName = (name: string) => name.trim().replace(/^(dr|mr|mrs|ms|miss|sr|fr|prof)\.?\s+/i, "").split(/\s+/)[0] || name;
