/** What a person is told after checking in or out, the same on the phone and on the entrance screen. */
import { ApiError } from "@/lib/api";
import { clock, duration, lateText } from "@/lib/duty/rules";
import type { Handover } from "@/lib/server/duty/store";

export type Acted = { action: "in" | "out"; at: string; late?: number; already?: boolean; since?: string; noted?: boolean; early?: boolean; confirm?: boolean; handover?: Handover | null };
export type Done = { title: string; text: string; handover: Handover | null };

export function resultOf(r: Acted, first: string): Done {
  const at = Date.parse(r.at);
  const confirm = r.confirm && !r.already ? " HR will confirm it." : "";
  if (r.action === "out") {
    const early = r.early ? " This is before the end of your shift." : "";
    const noted = r.noted ? " Your note is saved for the next shift." : "";
    return { title: `Checked out at ${clock(at)}`, text: `${duration(at - Date.parse(r.since!))} on duty.${early}${confirm}${noted} Get home safely, ${first}.`, handover: null };
  }
  return { title: `Checked in at ${clock(at)}`, text: `${r.already ? "You were already checked in." : lateText(r.late ?? 0)}${confirm} Have a good shift, ${first}.`, handover: r.handover ?? null };
}

export const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : "Could not reach the server. Check your connection and try again.");
