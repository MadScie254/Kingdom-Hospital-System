"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { BedDouble, Bell, CalendarDays, ChevronDown, FlaskConical, Globe, LayoutDashboard, LogOut, Menu, Pill, Receipt, RefreshCw, Settings, ShieldOff, Users, X } from "lucide-react";
import clsx from "clsx";
import { bestMatch, visibleNav, type NavGroup } from "@/lib/nav";
import { canOpen, ROLE_LABEL, type Role } from "@/lib/access";
import { CommandPalette } from "./command-palette";
import { ForcePassword } from "./force-password";
import { PcBanner } from "./pc-banner";
import { loadAll, signOut, useDB, usePending, useStatus, useUser } from "@/lib/store";
import { Avatar, ToastHost } from "./ui";
import { Logo } from "./logo";
import { ANCHOR, fmtDate, dayName } from "@/lib/format";
import { PORTAL_HOME } from "@/lib/site";
import { noticesFor, type Notice } from "@/lib/notices";

function Sidebar({ onNavigate, groups, pending }: { onNavigate?: () => void; groups: NavGroup[]; pending: number }) {
  const pathname = usePathname();
  const active = bestMatch(pathname);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <nav aria-label="Main" className="flex h-full flex-col">
      <div className="px-5 pb-2 pt-5">
        <Link href={PORTAL_HOME} onClick={onNavigate} aria-label="Go to the dashboard" className="inline-block rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"><Logo height={58} /></Link>
      </div>
      <div className="sidebar-scroll flex-1 overflow-y-auto px-3 pb-6">
        {groups.map((g) => (
          <div key={g.heading} className="mt-4 first:mt-1">
            <div className="px-3 pb-1.5 text-[11.5px] font-medium text-faint">{g.heading}</div>
            <ul className="space-y-0.5">
              {g.items.map((it) => {
                const Icon = it.icon;
                const hasKids = !!it.children;
                const childActive = it.children?.some((c) => c.href === active);
                const isOpen = open[it.href] ?? !!childActive;
                if (!hasKids) {
                  return (
                    <li key={it.href}>
                      <Link href={it.href} onClick={onNavigate} className="nav-link" data-active={active === it.href} aria-current={active === it.href ? "page" : undefined}>
                        <Icon size={17} strokeWidth={1.8} />{it.label}
                        {it.href === "/staff" && pending > 0 && <span className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-bad px-1.5 text-[11px] font-semibold text-white">{pending}</span>}
                      </Link>
                    </li>
                  );
                }
                return (
                  <li key={it.href}>
                    <button className="nav-link w-full cursor-pointer" data-active={!!childActive && !isOpen} aria-expanded={isOpen} onClick={() => setOpen({ ...open, [it.href]: !isOpen })}>
                      <Icon size={17} strokeWidth={1.8} />
                      <span className="flex-1 text-left">{it.label}</span>
                      <ChevronDown size={14} className={clsx("transition-transform", isOpen && "rotate-180")} />
                    </button>
                    {isOpen && (
                      <ul className="mb-1 mt-0.5 space-y-0.5">
                        {it.children!.map((c) => (
                          <li key={c.href}>
                            <Link href={c.href} onClick={onNavigate} className="nav-sub" data-active={active === c.href} aria-current={active === c.href ? "page" : undefined}>{c.label}</Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-line-2 px-3 py-3">
        <a href="/" className="nav-link"><Globe size={17} strokeWidth={1.8} />Back to website</a>
      </div>
    </nav>
  );
}

const QUICK = [
  { label: "Home", href: "/dashboard", icon: LayoutDashboard }, { label: "Patients", href: "/patients", icon: Users },
  { label: "Schedule", href: "/appointments", icon: CalendarDays }, { label: "Lab", href: "/lab", icon: FlaskConical },
  { label: "Pharmacy", href: "/pharmacy", icon: Pill }, { label: "Billing", href: "/billing", icon: Receipt }, { label: "Wards", href: "/admissions", icon: BedDouble },
];

function BottomNav({ role, onMore }: { role: Role | undefined; onMore: () => void }) {
  const pathname = usePathname();
  const items = QUICK.filter((i) => canOpen(role, i.href)).slice(0, 4);
  const tab = "flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] font-bold transition-colors";
  return (
    <nav aria-label="Quick links" className="no-print fixed inset-x-2.5 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-40 grid gap-1 rounded-full border border-line bg-white p-1.5 shadow-[0_14px_34px_-14px_rgb(11_21_38/0.35)] lg:hidden" style={{ gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))` }}>
      {items.map((i) => {
        const on = pathname === i.href || pathname.startsWith(i.href + "/");
        return <Link key={i.href} href={i.href} className={clsx(tab, on ? "bg-ink text-white" : "text-muted")} aria-current={on ? "page" : undefined}><i.icon size={19} strokeWidth={on ? 2.2 : 1.8} />{i.label}</Link>;
      })}
      <button type="button" className={clsx(tab, "text-muted")} onClick={onMore}><Menu size={19} strokeWidth={1.8} />More</button>
    </nav>
  );
}

/**
 * The bell. It used to be a link to the dashboard, so on the dashboard clicking it did nothing. It now opens a short list of what needs attention,
 * each line linking to the page where it can be dealt with. Escape, a tap outside or choosing a line closes it.
 */
function NotificationBell({ notices }: { notices: Notice[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const total = notices.reduce((n, x) => n + x.count, 0);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); box.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button className="btn btn-ghost btn-icon relative" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="true" aria-label={total > 0 ? `Notifications, ${total} need attention` : "Notifications, nothing needs attention"}>
        <Bell size={17} />
        {total > 0 && <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-semibold text-white">{total}</span>}
      </button>
      {open && (
        <div className="fixed inset-x-2 top-[4.5rem] z-50 overflow-hidden rounded-[14px] border border-line bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[19rem]" role="region" aria-label="Notifications">
          <div className="border-b border-line-2 px-3.5 py-2 text-xs font-medium text-muted">Needs attention</div>
          {notices.length === 0 ? (
            <p className="px-3.5 py-4 text-[13px] text-muted">Nothing needs attention right now.</p>
          ) : (
            <ul>
              {notices.map((n) => (
                <li key={n.key}>
                  <Link href={n.href} onClick={() => setOpen(false)} className="flex items-start gap-3 px-3.5 py-3 text-[13px] hover:bg-surface">
                    <span className="mt-[7px] h-2 w-2 shrink-0 rounded-full bg-bad" aria-hidden="true" />
                    <span className="min-w-0 flex-1">{n.text}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function NoAccess({ role }: { role: Role | undefined }) {
  return (
    <div className="card mx-auto mt-10 max-w-md p-8 text-center">
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface text-muted"><ShieldOff size={20} /></span>
      <h1 className="mt-4 text-lg font-semibold">This screen is not part of your access</h1>
      <p className="mt-1.5 text-[13px] text-muted">Your role is {role ? ROLE_LABEL[role] : "not set"}. If you need this screen, ask the hospital administrator.</p>
      <Link href="/dashboard" className="btn btn-primary mt-5">Go to home</Link>
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [mobile, setMobile] = useState(false);
  const [menu, setMenu] = useState(false);
  const { medicines, labOrders } = useDB();
  const status = useStatus();
  const user = useUser();
  const pending = usePending();
  const router = useRouter();
  const pathname = usePathname();
  const role = user?.role;
  useEffect(() => { if (status === "unauth") router.replace("/login"); }, [status, router]);
  const groups = useMemo(() => visibleNav(role), [role]);
  const notices = useMemo(() => noticesFor(role, {
    pending,
    critical: labOrders.filter((l) => l.flag === "Critical" && l.status !== "Released").length,
    lowStock: medicines.filter((m) => m.quantity <= m.reorder).length,
  }), [role, pending, labOrders, medicines]);
  if (status !== "ready") {
    return (
      <div className="sky-wash grid min-h-screen place-items-center p-6 text-center">
        <div>
          <Logo height={64} className="mx-auto" />
          {status === "error" ? (
            <>
              <p className="mt-6 text-[13px] text-muted">The hospital server could not be reached.</p>
              <button className="btn btn-primary mt-3" onClick={() => loadAll()}>Try again</button>
            </>
          ) : <p className="mt-6 text-[13px] text-muted">{status === "unauth" ? "Opening the sign in page" : "Loading hospital records"}</p>}
        </div>
      </div>
    );
  }
  if (user?.mustChange) return <ForcePassword />;
  return (
    <div className="app-shell min-h-screen">
      <aside className="no-print fixed inset-y-3 left-3 z-40 hidden w-[248px] overflow-hidden rounded-[22px] border border-line bg-white shadow-[0_24px_50px_-40px_rgb(11_21_38/0.45)] lg:block"><Sidebar groups={groups} pending={pending} /></aside>
      {mobile && (
        <div className="no-print fixed inset-0 z-50 lg:hidden">
          <div className="drawer-scrim absolute inset-0 bg-ink/50" onClick={() => setMobile(false)} />
          <aside className="drawer-panel absolute inset-y-2 left-2 w-[288px] max-w-[86vw] overflow-hidden rounded-[22px] bg-white">
            <button className="btn btn-ghost btn-icon absolute right-2 top-3" onClick={() => setMobile(false)} aria-label="Close menu"><X size={16} /></button>
            <Sidebar groups={groups} pending={pending} onNavigate={() => setMobile(false)} />
          </aside>
        </div>
      )}
      <div className="app-main lg:ml-[272px]">
        <header className="no-print sticky top-0 z-30 bg-surface/95 px-2.5 pb-1 pt-[calc(0.5rem+env(safe-area-inset-top))] sm:px-4 lg:pt-3">
          <div className="flex h-14 items-center gap-2 rounded-full border border-line bg-white pl-2 pr-2 shadow-[0_14px_34px_-28px_rgb(11_21_38/0.45)] sm:gap-3">
            <button className="btn btn-ghost btn-icon lg:hidden" onClick={() => setMobile(true)} aria-label="Open menu"><Menu size={18} /></button>
            <CommandPalette role={role} />
          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1.5">
            <button className="btn btn-ghost btn-icon max-sm:hidden" onClick={() => loadAll()} aria-label="Refresh records"><RefreshCw size={15} /></button>
            <span className="hidden pr-2 text-xs font-semibold text-muted xl:block">{dayName(ANCHOR)}, {fmtDate(ANCHOR)}</span>
            <NotificationBell notices={notices} />
            <div className="relative">
              <button className="flex items-center gap-2 rounded-full py-1 pl-1 pr-1.5 hover:bg-brand-50" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label="Account menu">
                <Avatar name={user?.name || "User"} size={30} />
                <span className="hidden text-left leading-tight md:block"><span className="block text-[13px] font-medium">{user?.name}</span><span className="block text-[11.5px] text-muted">{role ? ROLE_LABEL[role] : ""}</span></span>
                <ChevronDown size={14} className="text-faint" />
              </button>
              {menu && (
                <div className="absolute right-0 top-12 z-50 w-56 overflow-hidden rounded-[14px] border border-line bg-white py-1 shadow-xl" onMouseLeave={() => setMenu(false)}>
                  <div className="border-b border-line-2 px-3.5 py-2 text-xs text-muted [overflow-wrap:anywhere]">{user?.email}</div>
                  <Link href="/settings" onClick={() => setMenu(false)} className="flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] hover:bg-surface"><Settings size={15} />Settings</Link>
                  <a href="/" onClick={() => setMenu(false)} className="flex items-center gap-2.5 px-3.5 py-2.5 text-[13px] hover:bg-surface"><Globe size={15} />Hospital website</a>
                  <button className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[13px] hover:bg-surface" onClick={() => signOut()}><LogOut size={15} />Sign out</button>
                </div>
              )}
            </div>
          </div>
          </div>
        </header>
        <PcBanner admin={role === "admin"} />
        <main className="mx-auto max-w-[1400px] px-4 pb-28 pt-4 sm:px-6 lg:px-5 lg:pb-8"><div key={pathname} className="page-in">{canOpen(role, pathname) ? children : <NoAccess role={role} />}</div></main>
      </div>
      <BottomNav role={role} onMore={() => setMobile(true)} />
      <ToastHost />
    </div>
  );
}
