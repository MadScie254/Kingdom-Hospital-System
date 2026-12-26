import { QR_SECONDS } from "@/lib/duty/rules";
import { clientIp } from "@/lib/server/client-ip";
import { qrPath } from "@/lib/server/duty/qr";
import { readRev } from "@/lib/server/duty/signal";
import { qrToken, screenOf } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * The entrance screen's heartbeat: the code to show and whether anything changed. It never touches the
 * database. `have` is the half minute of the code already on screen, so it is only sent when it changes.
 */
export const GET = handle(async (req) => {
  const screen = await screenOf(req);
  if (!screen) throw new HttpError(401, "This screen has not been set up.");
  const now = Date.now(), period = QR_SECONDS * 1000;
  const window = Math.floor(now / period);
  const url = new URL(req.url);
  let code = null;
  if (url.searchParams.get("have") !== String(window)) {
    const link = `${url.origin}/in/go?k=${await qrToken(screen.id, clientIp(req), now)}`;
    code = { link, ...qrPath(link) };
  }
  return ok({ code, window, expiresIn: period - (now % period), rev: await readRev() });
});
