import { HttpError } from "../server/http";
import { NUMBERED, remaining } from "./reserve";
import { getState, setState } from "./state";
import { KEYS, startReturn, takeOver } from "./switch";
import type { Db, Status } from "./types";

const LABEL: Record<string, string> = { patient_mrn_seq: "Patient numbers", invoice_no_seq: "Invoice numbers", cashup_no_seq: "Cash-up numbers" };

/** Everything the banner and the administration page show, read in a few small queries. */
export async function getStatus(local: Db): Promise<Status> {
  const state = new Map<string, string>((await local.query(`select key, value from offline_state`)).map((r) => [r.key, r.value]));
  const mode = state.get("mode");
  const [{ n }] = await local.query(`select count(*)::int as n from offline_review where checked_at is null`);
  const numbers: Status["numbers"] = [];
  for (const q of NUMBERED) {
    const [seq] = await local.query(`select last_value::text as last_value, is_called from "${q.seq}"`);
    const [held] = await local.query(`select first::text as first, last::text as last from offline_blocks where seq = $1`, [q.seq]);
    const current = seq.is_called ? Number(seq.last_value) : Number(seq.last_value) - 1;
    numbers.push({ label: LABEL[q.seq] ?? q.seq, left: held ? Math.max(0, remaining({ seq: q.seq, first: Number(held.first), last: Number(held.last) }, current)) : 0 });
  }
  let returned: Status["returned"] = null;
  try {
    const r = JSON.parse(state.get(KEYS.lastReturn) ?? "null");
    if (r && typeof r.at === "string") returned = { at: r.at, applied: Number(r.applied) || 0, same: Number(r.same) || 0, toCheck: Number(r.toCheck) || 0 };
  } catch { /* an unreadable summary is shown as no summary */ }
  const reason = state.get(KEYS.reason);
  return {
    mode: mode === "offline" || mode === "returning" ? mode : "following",
    reason: reason === "auto" || reason === "manual" ? reason : null,
    since: state.get(KEYS.since) ?? null,
    copiedAt: state.get("copied_at") ?? null,
    toCheck: n,
    numbers,
    file: { at: state.get(KEYS.fileAt) ?? null, status: state.get(KEYS.fileStatus) ?? null },
    copyDir: state.get(KEYS.copyDir) ?? null,
    returned,
    error: state.get(KEYS.returnError) ?? state.get(KEYS.error) ?? null, // a failed return is the one problem that cannot wait
  };
}

/** The second folder the hourly file is copied to. An empty path clears it. */
export async function setCopyDir(local: Db, path: string): Promise<void> {
  const p = path.trim();
  if (p.length > 500 || p.includes("\0")) throw new HttpError(400, "That folder name is not usable.");
  if (!p) await local.query(`delete from offline_state where key = $1`, [KEYS.copyDir]);
  else await setState(local, KEYS.copyDir, p);
}

/**
 * "Work offline now". The administrator's own password is asked first, so a screen left open cannot start it. Returns "started", or "already"
 * when the PC was already offline. While the PC is sending its offline work it refuses.
 */
export async function startOffline(local: Db, user: { id: number; email: string }, password: string): Promise<"started" | "already"> {
  const ok = await local.query(
    `select 1 as ok from app_users where id = $1 and status = 'active' and role = 'admin' and password_hash = crypt($2, password_hash)`,
    [user.id, String(password ?? "")],
  );
  if (!ok.length) throw new HttpError(403, "That password is not right.");
  const before = await getState(local, "mode");
  if (before === "returning") throw new HttpError(409, "The PC is sending its offline work. Try again in a minute.");
  await takeOver(local, "manual");
  return before === "offline" ? "already" : "started";
}

/** "Send offline work and go back online": the engine does the sending. False when the PC was not offline. */
export const finishOffline = (local: Db): Promise<boolean> => startReturn(local);
