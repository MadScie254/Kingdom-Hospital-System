/**
 * The caller's address, taken only from the header the host writes itself. A caller can send any other
 * header they like, so on Vercel only Vercel's is read and elsewhere only Cloudflare's.
 */
export function clientIp(req: Request): string {
  const h = req.headers;
  const raw = process.env.VERCEL ? h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] : h.get("cf-connecting-ip");
  return (raw || "").trim().slice(0, 60);
}
