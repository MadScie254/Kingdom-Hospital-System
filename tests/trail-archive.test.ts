import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveTrail, linesToLoad } from "../lib/server/trail-archive";

const line = (n: number, db = "a") => ({ id: n, chain_pos: n, hash: `${db}${n}`.padEnd(20, "x") });
const lines = (count: number, db = "a") => Array.from({ length: count }, (_, i) => line(i + 1, db));
/** Answers the two questions the copy asks: what is the first line, and which lines come after this one. */
const trail = (log: ReturnType<typeof lines>, changes: ReturnType<typeof lines>) => async (text: string, params: unknown[] = []) => {
  const table = text.includes("from audit_changes") ? changes : log;
  if (!params.length) return table.slice(0, 1);
  return table.filter((r) => r.chain_pos > Number(params[0])).slice(0, Number(/limit (\d+)/.exec(text)![1]));
};
const store = () => {
  const kv = new Map<string, string>();
  const puts: string[] = [];
  return { kv, puts, get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { puts.push(k); kv.set(k, v); } };
};
const held = (s: ReturnType<typeof store>, table: string) => [...s.kv].filter(([k]) => k.includes(`/${table}/`)).sort().flatMap(([, v]) => JSON.parse(v).map((r: any) => r.chain_pos));

test("each line is copied once, in pieces, and the next night only the new ones", async () => {
  const s = store(), log = lines(5), changes = lines(2);
  const first = await archiveTrail(trail(log, changes), s, () => 2);
  assert.equal(first.lines, 7);
  assert.ok(first.bytes > 0);
  assert.deepEqual(held(s, "audit_log"), [1, 2, 3, 4, 5]);
  assert.deepEqual(held(s, "audit_changes"), [1, 2]);

  const written = s.puts.length;
  assert.equal((await archiveTrail(trail(log, changes), s, () => 2)).lines, 0);
  assert.equal(s.puts.length, written, "nothing new, so nothing written");

  log.push(line(6));
  assert.equal((await archiveTrail(trail(log, changes), s, () => 2)).lines, 1);
  assert.deepEqual(held(s, "audit_log"), [1, 2, 3, 4, 5, 6]);
});

test("a database that started a trail of its own never writes over another's copy", async () => {
  const s = store();
  await archiveTrail(trail(lines(3, "a"), []), s, () => 10);
  const before = new Map(s.kv);
  await archiveTrail(trail(lines(2, "b"), []), s, () => 10);
  for (const [k, v] of before) assert.equal(s.kv.get(k), v, k);
  assert.equal(s.kv.size, before.size * 2);
});

test("with no line written yet there is nothing to copy", async () => {
  const s = store();
  assert.deepEqual(await archiveTrail(trail([], []), s), { lines: 0, bytes: 0 });
  assert.equal(s.puts.length, 0);
});

test("a restore adds what is missing and never touches what is there", () => {
  // pieces arrive in any order and can overlap
  const copy = [line(4), line(5), line(1), line(2), line(3), line(4)];
  const load = (head?: { chain_pos: unknown; hash: unknown }) => linesToLoad(copy, head)?.map((r) => r.chain_pos) ?? null;
  assert.deepEqual(load(), [1, 2, 3, 4, 5]);
  assert.deepEqual(load({ chain_pos: "3", hash: line(3).hash }), [4, 5]);
  assert.deepEqual(load(line(5)), []);
  assert.equal(load({ chain_pos: 3, hash: line(3, "b").hash }), null, "a different trail");
  assert.equal(load({ chain_pos: 9, hash: line(9).hash }), null, "a trail that has gone further than the copy");
});

test("lines from a backup made before the seals are all kept, in their order", () => {
  const old = [{ id: 2 }, { id: 1 }, { id: 3 }];
  assert.deepEqual(linesToLoad(old, undefined)!.map((r) => r.id), [1, 2, 3]);
});
