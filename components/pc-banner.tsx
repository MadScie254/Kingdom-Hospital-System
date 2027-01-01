"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { bannerText, FOLLOW_NOTE, ONLINE_URL } from "@/lib/offline/mode";
import type { Status } from "@/lib/offline/types";

type Seen = Pick<Status, "mode" | "copiedAt" | "returned" | "toCheck">;

/**
 * On the hospital PC, says which system staff are working on: the web app's copy, the PC itself while the internet is gone, or the PC
 * sending its offline work back. Nothing in the web app: the test is written out here so the bundler sees a constant and drops the rest.
 */
export function PcBanner({ admin = false }: { admin?: boolean }) {
  if (process.env.NEXT_PUBLIC_KH_OFFLINE_PC !== "1") return null;
  return <Live admin={admin} />;
}

function Live({ admin }: { admin: boolean }) {
  const [seen, setSeen] = useState<Seen | null>(null);
  useEffect(() => {
    let gone = false;
    const load = () =>
      fetch("/api/offline/status", { credentials: "same-origin", cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => { if (!gone && s) setSeen(s); })
        .catch(() => { /* keep what the banner already says */ });
    load();
    const timer = setInterval(load, 15_000);
    return () => { gone = true; clearInterval(timer); };
  }, []);
  const mode = seen?.mode ?? "following";
  const tone = mode === "following" ? "border-[#f1d8a8] bg-warn-50" : mode === "offline" ? "border-[#c9dcf3] bg-brand-50" : "border-line bg-surface";
  return (
    <div className={`no-print border-b px-4 py-2 text-center text-[13px] leading-relaxed ${tone}`} role="status">
      {(seen && bannerText(seen)) || FOLLOW_NOTE}{" "}
      {mode === "following" && <a className="font-semibold underline" href={ONLINE_URL}>Open the web app</a>}
      {admin && seen && seen.toCheck > 0 && <Link className="ml-2 font-semibold underline" href="/offline">{seen.toCheck} offline {seen.toCheck === 1 ? "change" : "changes"} to check</Link>}
    </div>
  );
}
