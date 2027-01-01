/**
 * Makes an error message fit to print in a log. Cloud addresses carry the database password, so the log never shows an address:
 * the given connection strings, their host names and passwords, any other postgres:// address and any neon.tech host are taken out.
 * Long messages are cut at 200 characters.
 */
export function redact(message: string, urls: readonly string[]): string {
  let out = String(message ?? "");
  const secrets: string[] = [];
  for (const url of urls) {
    if (!url) continue;
    secrets.push(url);
    try {
      const u = new URL(url);
      for (const part of [u.hostname, decodeURIComponent(u.password), decodeURIComponent(u.username)]) if (part) secrets.push(part);
    } catch {
      // not an address: nothing more to take out of it
    }
  }
  for (const s of secrets.sort((a, b) => b.length - a.length)) out = out.split(s).join("<hidden>");
  out = out.replace(/postgres(?:ql)?:\/\/\S+/gi, "<hidden>").replace(/[a-z0-9.-]+\.neon\.tech/gi, "<hidden>");
  return out.length > 200 ? `${out.slice(0, 197)}...` : out;
}
