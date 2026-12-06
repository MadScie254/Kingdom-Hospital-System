import { AUDIT_ROLES } from "@/lib/audit-trail";
import { readAudit } from "@/lib/server/audit-read";
import { sql } from "@/lib/server/db";
import { handle, ok, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** One page of the audit trail. Reading only: nothing in the browser can add to the trail or change it. */
export const GET = handle(async (req) => {
  const u = await requireUser(req, { roles: AUDIT_ROLES });
  return ok(await readAudit(sql(), u, new URL(req.url).searchParams));
});
