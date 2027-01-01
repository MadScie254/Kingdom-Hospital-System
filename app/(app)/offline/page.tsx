"use client";
import { lazy, Suspense } from "react";
import { notFound } from "next/navigation";

/** Only the hospital PC has this page. The test is written out, not through offlinePc(), so the bundler sees a constant and leaves the screen out of the web build. */
const Admin = process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1" ? lazy(() => import("@/components/offline/admin").then((m) => ({ default: m.OfflineAdmin }))) : null;

export default function Page() {
  if (!Admin) notFound();
  return <Suspense fallback={null}><Admin /></Suspense>;
}
