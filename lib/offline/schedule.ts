/** Nairobi is UTC+3 all year (no daylight saving). The hospital keeps its hours there, whatever the PC's own clock says. */
const NAIROBI_MS = 3 * 3_600_000;
const nairobi = (d: Date) => new Date(d.getTime() + NAIROBI_MS);
const hourOf = (d: Date) => nairobi(d).getUTCHours();
const dateOf = (d: Date) => nairobi(d).toISOString().slice(0, 10);

/** How long to wait before the next copy: 15 minutes from 06:00 up to 22:00 Nairobi time, otherwise 2 hours. */
export function nextDelayMs(now: Date): number {
  const h = hourOf(now);
  return h >= 6 && h < 22 ? 15 * 60_000 : 2 * 3_600_000;
}

/** The nightly check is due from 02:00 to 05:00 Nairobi time, once per Nairobi date. A last check that is missing or unreadable counts as never. */
export function checkDue(now: Date, lastCheck: Date | null): boolean {
  const h = hourOf(now);
  if (h < 2 || h >= 5) return false;
  if (!lastCheck || Number.isNaN(lastCheck.getTime())) return true;
  return dateOf(lastCheck) !== dateOf(now);
}
