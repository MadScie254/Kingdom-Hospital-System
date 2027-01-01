/**
 * The caller's address, taken only from the header the host writes itself. A caller can send any other
 * header they like, so on Vercel only Vercel's is read and elsewhere only Cloudflare's.
 */
export function clientIp(req: Request): string {
  const h = req.headers;
  const raw = process.env.VERCEL ? h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] : h.get("cf-connecting-ip");
  return (raw || "").trim().slice(0, 60);
}

/**
 * The place a sign-in try is counted against. An IPv4 caller is its address. An IPv6 caller holds a whole /64 and can
 * change address within it at will, so it is counted by the /64.
 */
export function sourceOf(ip: string): string {
  const v = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  if (!v.includes(":")) return v;
  const [head, tail] = v.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(":") : [];
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - last.length)).fill("0"), ...last);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
