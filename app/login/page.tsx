"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AuthSplit, Iris } from "@/components/auth-frame";
import { api, ApiError } from "@/lib/api";
import { DOORS, NOT_ADMIN_MESSAGE, PORTAL_HOME, allowedForMode, loginMode, type LoginMode } from "@/lib/site";
import { loadAll, signOut, useStatus } from "@/lib/store";

const DOOR_COPY: Record<LoginMode, { title: string; hint: string }> = {
  staff: { title: "Hospital staff sign in", hint: "Use your email and password. First time here? Use the temporary password from your approval email." },
  admin: { title: "Administrator sign in", hint: "For hospital managers and system administrators. Use your email and password." },
};

export default function Login() {
  const router = useRouter();
  const status = useStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The page is prerendered, so it starts on the staff door and reads ?as= once it is in the browser.
  const [mode, setMode] = useState<LoginMode>("staff");

  useEffect(() => { setMode(loginMode(window.location.search)); }, []);
  useEffect(() => { if (status === "ready") router.replace(PORTAL_HOME); }, [status, router]);

  function choose(next: LoginMode) {
    setMode(next);
    setError("");
    window.history.replaceState(null, "", `/login?as=${next}`);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError("");
    try {
      const r = await api<{ user: { role: string } }>("/api/login", { method: "POST", body: { email: f.get("email"), password: f.get("password") } });
      if (!allowedForMode(mode, r.user.role)) {
        // The administrator door is for administrators only. Never leave a staff account half signed in behind it.
        await signOut();
        setError(NOT_ADMIN_MESSAGE);
        setBusy(false);
        return;
      }
      await loadAll();
      router.replace(PORTAL_HOME);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <AuthSplit
      aside={
        <>
          <Iris />
          <div className="max-w-md">
            <h1 className="text-[34px] font-medium leading-[1.12] tracking-[-0.03em] text-text">Every patient, bed and bill, in <span className="text-sky">one record</span>.</h1>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">Registration, clinics, laboratory, wards, pharmacy and SHA claims share one source of truth, so the front desk and the ward always see the same patient.</p>
          </div>
        </>
      }
    >
      <form onSubmit={submit}>
        <fieldset className="mb-7">
          <legend className="label">Sign in as</legend>
          <div className="grid grid-cols-2 gap-1 rounded-full border border-line bg-surface p-1">
            {DOORS.map((d) => (
              <label key={d.mode} className="relative">
                <input type="radio" name="door" value={d.mode} checked={mode === d.mode} onChange={() => choose(d.mode)} className="peer sr-only" />
                <span className="block cursor-pointer rounded-full px-3 py-2 text-center text-[13px] font-semibold text-muted transition-colors peer-checked:bg-ink peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand">{d.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <h2 className="text-[26px] font-semibold tracking-[-0.025em]">{DOOR_COPY[mode].title}</h2>
        <p className="mt-1.5 text-[13px] text-muted">{DOOR_COPY[mode].hint}</p>
        <div className="mt-7 space-y-4">
          <label className="block"><span className="label">Email</span><input className="input h-11" name="email" type="email" autoComplete="username" required autoFocus /></label>
          <label className="block"><span className="label">Password</span><input className="input h-11" name="password" type="password" autoComplete="current-password" required /></label>
          <div className="-mt-1 text-right"><Link href="/forgot" className="text-[13px] font-semibold text-brand hover:underline">Forgot your password?</Link></div>
        </div>
        {error && <p className="mt-4 rounded-[10px] bg-bad-50 px-3 py-2 text-[13px] text-bad" role="alert">{error}</p>}
        <button className="btn btn-primary mt-6 h-11 w-full text-sm" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
        <p className="mt-6 text-center text-[13px] text-muted">New to the hospital? <Link href="/signup" className="font-semibold text-brand hover:underline">Request access</Link></p>
        <p className="mt-3 text-center text-[13px]"><a href="/" className="font-semibold text-brand hover:underline">Back to website</a></p>
        <p className="mt-3 text-center text-xs leading-relaxed text-muted">Patient records are confidential and every change is logged against your name.</p>
      </form>
    </AuthSplit>
  );
}
