import { readIntegrity } from "@/lib/server/audit-read";
import { sql } from "@/lib/server/db";
import { handle, ok, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Checks the seal on every line of the audit trail. */
export const GET = handle(async (req) => {
  const u = await requireUser(req, { admin: true });
  return ok(await readIntegrity(sql(), u));
});
