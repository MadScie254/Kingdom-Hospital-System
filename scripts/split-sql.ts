/** Cuts schema.sql into single statements. A `$$` body stays in one piece, and comment lines are dropped. */
export function split(text: string): string[] {
  const out: string[] = [];
  let cur = "", inDollar = false;
  for (const line of text.split("\n")) {
    if (line.trim().startsWith("--")) continue;
    cur += line + "\n";
    if (((line.match(/\$\$/g) || []).length) % 2 === 1) inDollar = !inDollar;
    if (!inDollar && line.trimEnd().endsWith(";")) { out.push(cur.trim()); cur = ""; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
