import { handle, HttpError, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ action: string }> };

/**
 * The hospital PC's own administration: its status, the switch to work offline, the return and the list of changes to check. The web app has
 * no such routes. The test is written out here, not through offlinePc(), so the bundler sees a constant and leaves everything behind it,
 * the offline code with it, out of the web build.
 */
const run = async (req: Request, { params }: Ctx, write: boolean) => {
  if (process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1") {
    const user = await requireUser(req, { write });
    return (require("@/lib/offline/api") as typeof import("@/lib/offline/api")).offlineApi((await params).action, req, user);
  }
  throw new HttpError(404, "Not found.");
};

export const GET = handle<Ctx>((req, ctx) => run(req, ctx, false));
export const POST = handle<Ctx>((req, ctx) => run(req, ctx, true));
