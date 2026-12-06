"use client";
import { useState } from "react";
import { variance } from "@/lib/cashup";
import type { Row } from "@/lib/collections";
import { kes } from "@/lib/format";
import { db, loadAll } from "@/lib/store";
import { Dialog, toast } from "./ui";

/** The sign-off for a closed cash-up. It asks first, because an approval cannot be taken back. */
export function useApprove() {
  const [c, set] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!c || busy) return;
    setBusy(true);
    const res = await db.action("cashup.approve", { id: c.id });
    setBusy(false);
    set(null);
    if (res) toast(`Cash-up ${c.no} approved`);
    else void loadAll(); // someone may have approved it a moment earlier, so show what is true now
  };

  const v = c ? variance(Number(c.expectedCash) || 0, Number(c.countedCash) || 0) : null;
  const node = (
    <Dialog open={!!c} onClose={() => { if (!busy) set(null); }} title={`Approve cash-up ${c?.no ?? ""}`}
      footer={<><button className="btn btn-secondary" disabled={busy} onClick={() => set(null)}>Not yet</button><button className="btn btn-primary" disabled={busy} onClick={run}>{busy ? "Approving" : "Approve cash-up"}</button></>}>
      {c && v && (
        <div className="space-y-3 text-text">
          <p>{c.cashier} counted <strong>{kes(Number(c.countedCash) || 0)}</strong> against <strong>{kes(Number(c.expectedCash) || 0)}</strong> expected: <strong>{v.label}</strong>.</p>
          {c.note && <p className="rounded-lg bg-surface px-3 py-2 text-muted">Note from the cashier: {c.note}</p>}
          <p className="text-muted">Approving says you have checked the count and accept it. It cannot be undone.</p>
        </div>
      )}
    </Dialog>
  );
  return { ask: (row: Row) => set(row), node };
}
