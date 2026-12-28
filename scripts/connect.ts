import { neon } from "@neondatabase/serverless";
import { type LazyQuery, type PgSql, pgConnect } from "../lib/server/db-pg";

const parts = (url: string) => {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^\[|\]$/g, ""), socket: u.searchParams.get("host") || "" };
  } catch {
    return { host: "", socket: "" };
  }
};

/** Neon addresses use the Neon HTTP driver. */
export const isNeonUrl = (url: string) => parts(url).host.endsWith(".neon.tech");

/** True for a database on this computer: localhost, 127.0.0.1, ::1 or a unix socket. */
export const isLocalUrl = (url: string) => {
  const { host, socket } = parts(url);
  return ["localhost", "127.0.0.1", "::1"].includes(host) || (host === "" && socket.startsWith("/"));
};

/** One call for scripts: Neon over HTTP for a Neon address, node-postgres for any other. */
export function connect(url: string): PgSql {
  if (!isNeonUrl(url)) return pgConnect(url);
  const n = neon(url);
  return {
    query: (text, params) => n.query(text, params as any[]) as unknown as LazyQuery,
    transaction: (queries) => n.transaction(queries as any) as Promise<any[][]>,
    end: async () => {},
  };
}
