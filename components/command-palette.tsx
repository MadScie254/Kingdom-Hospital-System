"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft, Search } from "lucide-react";
import clsx from "clsx";
import type { Role } from "@/lib/access";
import { commandsFor, type Person } from "@/lib/palette";
import { useDB } from "@/lib/store";
import { Avatar } from "./ui";

/**
 * Search and jump: patients, the common things to do, and every screen the role can open. Opens from the header or with Ctrl+K
 * (Cmd+K on a Mac) from anywhere in the portal. lib/palette.ts decides what is offered and in what order.
 */
export function CommandPalette({ role }: { role: Role | undefined }) {
  const [open, setOpen] = useState(false);
  const [mac, setMac] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((was) => !was);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-keyshortcuts={mac ? "Meta+K" : "Control+K"} className="flex h-10 min-w-0 max-w-md flex-1 cursor-pointer items-center gap-2.5 rounded-full border border-line bg-white px-3.5 text-left text-[13px] text-faint shadow-[0_8px_20px_-18px_rgb(11_21_38/0.45)] transition-colors hover:border-brand">
        <Search size={15} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate sm:hidden">Search</span>
        <span className="hidden min-w-0 flex-1 truncate sm:block">Search patients and screens</span>
        <kbd className="hidden shrink-0 rounded-md border border-line bg-surface px-1.5 py-0.5 font-sans text-[11px] font-bold text-muted sm:block">{mac ? "⌘ K" : "Ctrl K"}</kbd>
      </button>
      {open && <Palette role={role} onClose={close} />}
    </>
  );
}

function Palette({ role, onClose }: { role: Role | undefined; onClose: () => void }) {
  const { patients } = useDB();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useId();
  const box = useRef<HTMLUListElement>(null);
  const found = useMemo(() => commandsFor(role, patients as unknown as Person[], q), [role, patients, q]);
  const active = Math.min(at, found.length - 1);

  useEffect(() => { box.current?.querySelector(`[data-at="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const go = (href: string) => {
    onClose();
    router.push(href);
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    // The field is the only stop: the arrows move the choice, so Tab has nowhere to go behind the dialog.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (!found.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((active + 1) % found.length); }
    if (e.key === "ArrowUp") { e.preventDefault(); setAt((active - 1 + found.length) % found.length); }
    if (e.key === "Enter") { e.preventDefault(); go(found[active].href); }
  };

  return (
    <div className="no-print fixed inset-0 z-[80]">
      <div className="drawer-scrim absolute inset-0 bg-ink/45" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Search and jump" className="screen-in relative mx-auto mt-[max(0.75rem,9vh)] flex max-h-[min(34rem,80vh)] w-[min(38rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-[20px] border border-line bg-white shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line-2 px-4">
          <Search size={17} className="shrink-0 text-brand" />
          <input
            autoFocus
            value={q}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={key}
            role="combobox"
            aria-expanded="true"
            aria-controls={list}
            aria-activedescendant={found.length ? `${list}-${active}` : undefined}
            aria-label="Patient name, file number, phone or screen"
            placeholder="Patient name, file number, phone or screen"
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-text outline-none placeholder:text-faint"
          />
          <button type="button" tabIndex={-1} onClick={onClose} className="shrink-0 cursor-pointer rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-bold text-muted hover:text-brand">Esc</button>
        </div>
        <ul ref={box} id={list} role="listbox" aria-label="Results" className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
          {found.map((c, i) => (
            <li key={c.href} role="presentation">
              {c.group !== found[i - 1]?.group && <div role="presentation" className="px-3 pb-1 pt-2.5 text-xs font-bold text-faint">{c.group}</div>}
              <div
                id={`${list}-${i}`}
                data-at={i}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setAt(i)}
                onClick={() => go(c.href)}
                className={clsx("flex cursor-pointer items-center gap-3 rounded-[12px] px-3 py-2.5", i === active ? "bg-brand-50 text-brand" : "text-text")}
              >
                {c.group === "Patients" && <Avatar name={c.label} size={28} />}
                {/* On a phone the detail goes under the name, so the name is never cut short to make room for it. */}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-semibold">{c.label}</span>
                  <span className="block truncate text-xs text-muted sm:hidden">{c.hint}</span>
                </span>
                <span className="hidden shrink-0 text-xs text-muted sm:block">{c.hint}</span>
                <CornerDownLeft size={14} className={clsx("shrink-0", i === active ? "opacity-100" : "opacity-0")} aria-hidden="true" />
              </div>
            </li>
          ))}
          {found.length === 0 && <li role="presentation" className="px-3 py-8 text-center text-[13px] text-muted">Nothing matches that. Try a patient&apos;s name or file number, or the name of a screen.</li>}
        </ul>
      </div>
    </div>
  );
}
