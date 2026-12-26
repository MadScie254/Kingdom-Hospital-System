import { sql } from "@/lib/server/db";
import { OPS, overview } from "@/lib/server/duty/admin";
import { bumpRev } from "@/lib/server/duty/signal";
import { handle, HttpError, ok, readBody, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const u = await requireUser(req, { admin: true });
  return ok(await overview(sql(), u));
});

export const POST = handle(async (req) => {
  const u = await requireUser(req, { write: true, admin: true });
  const b = await readBody<Record<string, unknown>>(req);
  const op = String(b.op);
  if (!Object.hasOwn(OPS, op)) throw new HttpError(400, "Unknown action.");
  const result = await OPS[op](sql(), u, b);
  // a removed screen notices within seconds, instead of showing codes that no phone will accept
  if (op === "removeScreen") await bumpRev();
  return ok(result);
});
