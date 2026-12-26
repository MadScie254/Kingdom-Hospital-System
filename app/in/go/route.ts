import { SCAN_SECONDS } from "@/lib/duty/rules";
import { clientIp } from "@/lib/server/client-ip";
import { sql } from "@/lib/server/db";
import { liveScreen, wifiRequired } from "@/lib/server/duty/store";
import { PASS_COOKIE, netHash, readQr, sealPass, setCookie } from "@/lib/server/duty/tokens";

export const dynamic = "force-dynamic";

const to = (location: string, cookie?: string) => {
  const res = new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
  if (cookie) res.headers.append("set-cookie", cookie);
  return res;
};

/**
 * Where the code on the entrance screen leads. The code is read here, before any page downloads, so a slow
 * phone has five minutes to finish instead of half a minute.
 */
export async function GET(req: Request) {
  try {
    const qr = await readQr(new URL(req.url).searchParams.get("k"));
    if (!qr) return to("/in?go=old");
    const s = sql();
    if (!(await liveScreen(s, qr.screenId))) return to("/in?go=old");
    const here = await netHash(clientIp(req));
    // on the screen's own network the phone is at the hospital; off it, it will have to say where it is
    const ok = here === qr.net ? "wifi" : (await wifiRequired(s)) ? undefined : "any";
    const pass = await sealPass({ s: qr.screenId, n: here, at: Date.now(), ok }, SCAN_SECONDS);
    return to("/in?go=1", setCookie(PASS_COOKIE, pass, SCAN_SECONDS));
  } catch (e) {
    console.error("scan error", (e as Error)?.message || e);
    return to("/in?go=failed");
  }
}
