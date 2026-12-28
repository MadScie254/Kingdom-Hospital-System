import { getState, modeGuardStatement } from "./state";
import type { Db } from "./types";

/**
 * The numbers people read and quote (patient number, invoice number, cash-up number). Each comes from one sequence. While the cloud is
 * reachable the PC takes a block of numbers from the cloud's sequence and keeps it for use offline, so the two never hand out the same number.
 */
export type Numbered = { seq: string; table: string; size: number };
export const NUMBERED: readonly Numbered[] = [
  { seq: "patient_mrn_seq", table: "patients", size: 200 },
  { seq: "invoice_no_seq", table: "invoices", size: 1000 },
  { seq: "cashup_no_seq", table: "cashups", size: 100 },
];

export type Block = { seq: string; first: number; last: number };

/** Numbers of the block still unused when the sequence is at `current`: a sequence from before the block counts as nothing used. */
export const remaining = (block: Block, current: number): number => block.last - Math.max(current, block.first - 1);

/**
 * Takes the next `size` numbers of the cloud's sequence. The cloud's own numbering carries on after them. The web app picks a number inside the
 * insert that uses it, so the table is locked first: that waits for inserts still open, and no insert can pick a number between the two steps.
 */
export async function takeBlock(cloud: Db, n: Numbered): Promise<Block> {
  const done = await cloud.transaction([
    cloud.query(`lock table "${n.table}" in share row exclusive mode`),
    cloud.query(`select setval($1::regclass, nextval($1::regclass) + $2::bigint - 1)::text as last`, [n.seq, n.size]),
  ]);
  const last = Number(done[1][0].last);
  return { seq: n.seq, first: last - n.size + 1, last };
}

/**
 * Takes a new block for each number the PC has none for, or has used more than half of, and sets the PC's sequence to run exactly through it.
 * When the block is used up the PC's sequence stops with an error and never hands out a number outside it. Returns the blocks taken.
 * It takes nothing from the cloud unless the PC is following, so no numbers are wasted while the PC is offline or sending its work.
 */
export async function reserveIfNeeded(cloud: Db, local: Db): Promise<Block[]> {
  const taken: Block[] = [];
  const mode = await getState(local, "mode");
  if (mode === "offline" || mode === "returning") return taken;
  for (const n of NUMBERED) {
    const [seq] = await local.query(`select last_value::text as last_value, is_called from "${n.seq}"`);
    const current = seq.is_called ? Number(seq.last_value) : Number(seq.last_value) - 1;
    const [held] = await local.query(`select first::text as first, last::text as last from offline_blocks where seq = $1`, [n.seq]);
    if (held && remaining({ seq: n.seq, first: Number(held.first), last: Number(held.last) }, current) >= n.size / 2) continue;
    const block = await takeBlock(cloud, n);
    if (!Number.isSafeInteger(block.first) || !Number.isSafeInteger(block.last)) throw new Error(`The cloud gave an unusable block for ${n.seq}.`);
    const guard = modeGuardStatement("following");
    await local.transaction([
      local.query(guard.text, guard.params),
      local.query(`alter sequence "${n.seq}" start with ${block.first} minvalue ${block.first} maxvalue ${block.last} restart with ${block.first}`),
      local.query(
        `insert into offline_blocks (seq, first, last, taken_at) values ($1, $2, $3, now())
         on conflict (seq) do update set first = excluded.first, last = excluded.last, taken_at = now()`, [n.seq, block.first, block.last]),
    ]);
    taken.push(block);
  }
  return taken;
}
