import type { Session } from "../server/auth";
import { sql } from "../server/db";
import { HttpError, ok, readBody } from "../server/http";
import { finishOffline, getStatus, setCopyDir, startOffline } from "./admin";
import { currentMode } from "./guard";
import { listReview, markChecked } from "./review";
import type { Db } from "./types";

/** The routes after /api/offline/ that only an administrator may call, and the method each answers to. `status` is for anyone signed in. */
const ADMIN_ROUTES: Record<string, "GET" | "POST"> = { review: "GET", "copy-dir": "POST", start: "POST", finish: "POST", checked: "POST" };

/** Everything behind /api/offline/<name>, for the hospital PC. The route file loads this only in the PC build. */
export async function offlineApi(name: string, req: Request, user: Session): Promise<Response> {
  const db = sql() as unknown as Db;
  if (name === "status") {
    if (req.method !== "GET") throw new HttpError(404, "Unknown action.");
    return ok(await getStatus(db));
  }
  if (!Object.hasOwn(ADMIN_ROUTES, name) || ADMIN_ROUTES[name] !== req.method) throw new HttpError(404, "Unknown action.");
  if (user.role !== "admin") throw new HttpError(403, "Only an administrator can do that.");
  if (name === "review") return ok({ items: await listReview(db, new URL(req.url).searchParams.get("checked") === "1") });
  const body = await readBody(req, 10_000);
  if (name === "copy-dir") {
    if (typeof body?.path !== "string") throw new HttpError(400, "Give the folder.");
    await setCopyDir(db, body.path);
    return ok({ ok: true });
  }
  if (name === "start") {
    const result = await startOffline(db, { id: user.uid, email: user.email }, typeof body?.password === "string" ? body.password : "");
    await currentMode(0); // the next request must already see the new mode, not the one kept for five seconds
    return ok({ result });
  }
  if (name === "finish") {
    const started = await finishOffline(db);
    await currentMode(0);
    return ok({ started });
  }
  const id = Number(body?.id);
  if (!Number.isSafeInteger(id)) throw new HttpError(400, "Say which change.");
  if (!(await markChecked(db, id, user.email, typeof body?.note === "string" ? body.note : ""))) throw new HttpError(404, "That change was not found, or was already checked.");
  return ok({ ok: true });
}
