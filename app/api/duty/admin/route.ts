import { sql } from "@/lib/server/db";
import { OPS, overview } from "@/lib/server/duty/admin";
import { bumpRev } from "@/lib/server/duty/signal";
import { handle, HttpError, ok, readBody, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const u = await requireUser(req, { admin: true });
  return ok(await overview(sql(), u));
});

/** Changes the entrance screen should hear about. */
const REDRAW = new Set(["approvePhone", "removePhone", "removeShift", "removeScreen"]);

export const POST = handle(async (req) => {
  const u = await requireUser(req, { write: true, admin: true });
  const b = await readBody<Record<string, unknown>>(req);
  const op = String(b.op);
  if (!Object.hasOwn(OPS, op)) throw new HttpError(400, "Unknown action.");
  const result = await OPS[op](sql(), u, b);
  // the entrance screen redraws within seconds, and a removed one stops showing codes that no phone will accept
  if (REDRAW.has(op)) await bumpRev();
  return ok(result);
});
