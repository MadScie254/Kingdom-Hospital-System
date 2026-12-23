import { canOpen, canRead, type Role } from "./access";
import { visibleNav } from "./nav";

/** What the search box (Ctrl+K) offers: patients, a few things to do, and every screen the role can open. */
export type Command = { group: "Patients" | "Do" | "Go to"; label: string; hint: string; href: string };

export type Person = { id: number; name: string; mrn: string; phone: string };
type Entry = Command & { words?: string };

const ACTIONS: Entry[] = [
  { group: "Do", label: "Register patient", hint: "", words: "new patient add", href: "/patients/new" },
  { group: "Do", label: "Book appointment", hint: "", words: "new appointment schedule", href: "/appointments" },
  { group: "Do", label: "New invoice", hint: "", words: "bill payment", href: "/billing/new" },
];

/** 3 when the name starts with what was typed, 2 when each word typed starts a word of the name, 1 when each is found anywhere, else 0. */
function score(entry: Entry, query: string, tokens: string[]): number {
  const label = entry.label.toLowerCase();
  if (label.startsWith(query)) return 3;
  const starts = label.split(/[^a-z0-9]+/);
  if (tokens.every((t) => starts.some((w) => w.startsWith(t)))) return 2;
  // The section and the extra words count only once there is enough typed to mean something.
  const all = query.length < 3 ? label : `${label} ${entry.hint} ${entry.words ?? ""}`.toLowerCase();
  return tokens.every((t) => all.includes(t)) ? 1 : 0;
}

function patientsMatching(role: Role | undefined, patients: Person[], query: string): Command[] {
  if (query.length < 2 || !canRead(role, "patients")) return [];
  const squashed = query.replace(/\s/g, "");
  return patients
    .filter((p) => p.name.toLowerCase().includes(query) || p.mrn.toLowerCase().includes(query) || (squashed.length >= 3 && p.phone.replace(/\s/g, "").includes(squashed)))
    // A role that may read patient records is not always a role that may open a patient's file.
    .filter((p) => canOpen(role, `/patients/${p.id}`))
    .slice(0, 6)
    .map((p) => ({ group: "Patients", label: p.name, hint: `${p.mrn}, ${p.phone}`, href: `/patients/${p.id}` }));
}

export function commandsFor(role: Role | undefined, patients: Person[], typed: string): Command[] {
  const query = typed.trim().toLowerCase();
  const tokens = query.split(/\s+/).filter(Boolean);
  const actions = ACTIONS.filter((a) => canOpen(role, a.href));
  const menu = visibleNav(role);
  const best = (entries: Entry[], most: number) =>
    !query
      ? entries.slice(0, most)
      : entries
          .map((entry) => ({ entry, rank: score(entry, query, tokens) }))
          .filter((x) => x.rank > 0)
          .sort((a, b) => b.rank - a.rank)
          .slice(0, most)
          .map((x) => x.entry);

  // With nothing typed, one line for each part of the menu; once something is typed, every screen in it.
  const screens: Entry[] = menu.flatMap((g) =>
    g.items.flatMap((item): Entry[] => {
      if (!item.children) return [{ group: "Go to", label: item.label, hint: g.heading, href: item.href }];
      if (!query) return [{ group: "Go to", label: item.label, hint: g.heading, href: item.children[0].href }];
      return item.children.map((c) => ({ group: "Go to", label: c.label, hint: item.label, href: c.href }));
    }),
  );

  const found = [...patientsMatching(role, patients, query), ...best(actions, 4), ...best(screens, query ? 8 : 6)];
  const seen = new Set<string>();
  return found.filter((c) => !seen.has(c.href) && seen.add(c.href)).map(({ group, label, hint, href }) => ({ group, label, hint, href }));
}
