import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { XLSX_MIME, buildXlsx, type Sheet } from "../lib/xlsx";

/** Reads a stored (uncompressed) zip back, checking every CRC on the way. */
function unzip(bytes: Uint8Array): Map<string, string> {
  assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], "starts with a local file header");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(dv.getUint32(end, true), 0x06054b50, "ends with the end of central directory record");
  const count = dv.getUint16(end + 10, true);
  assert.equal(dv.getUint16(end + 8, true), count);
  let p = dv.getUint32(end + 16, true);
  const text = new TextDecoder("utf-8", { fatal: true });
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50);
    const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 20, true), plain = dv.getUint32(p + 24, true);
    const n = dv.getUint16(p + 28, true), x = dv.getUint16(p + 30, true), c = dv.getUint16(p + 32, true);
    const at = dv.getUint32(p + 42, true);
    const name = text.decode(bytes.subarray(p + 46, p + 46 + n));
    assert.equal(dv.getUint32(at, true), 0x04034b50);
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    const data = bytes.subarray(start, start + size);
    assert.equal(method, 0, `${name} is stored`);
    assert.equal(size, plain);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.set(name, text.decode(data));
    p += 46 + n + x + c;
  }
  return out;
}

/** Not a full XML parser: it catches unbalanced or crossed tags, bare ampersands and characters XML forbids. */
function assertWellFormed(name: string, xml: string) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>/, `${name} has the XML declaration`);
  assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/, `${name} has a character XML forbids`);
  assert.doesNotMatch(xml, /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/, `${name} has a bare ampersand`);
  const stack: string[] = [];
  for (const m of xml.replace(/<\?[\s\S]*?\?>/, "").matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|[^>"])*?)(\/?)>/g)) {
    const [, close, tag, , selfClosed] = m;
    if (selfClosed) continue;
    if (!close) stack.push(tag);
    else assert.equal(stack.pop(), tag, `${name}: </${tag}> closes the wrong tag`);
  }
  assert.deepEqual(stack, [], `${name}: tags left open`);
}

const sample: Sheet[] = [{
  name: "Ageing",
  columns: [
    { header: "Patient", key: "patient" }, { header: "Invoices", key: "n", type: "int" },
    { header: "Owed (KES)", key: "owed", type: "money" }, { header: "Due", key: "due", type: "date" },
  ],
  rows: [{ patient: "Wanjiru Njeri", n: 2, owed: 1234.5, due: "2026-12-03" }, { patient: "Otieno Ouma", n: 1, owed: 800, due: "2000-01-01" }],
  totals: { patient: "Total", n: 3, owed: 2034.5 },
}];
const parts = (sheets: Sheet[] = sample) => unzip(buildXlsx(sheets));
const sheet1 = (sheets?: Sheet[]) => parts(sheets).get("xl/worksheets/sheet1.xml")!;
const cell = (xml: string, ref: string) => xml.match(new RegExp(`<c r="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`))?.[0] ?? "";

/** The number format code behind a cell's style, read back from styles.xml. */
function formatOf(files: Map<string, string>, cellXml: string): string {
  const s = Number(/ s="(\d+)"/.exec(cellXml)?.[1] ?? 0);
  const styles = files.get("xl/styles.xml")!;
  const xfs = [...styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)![0].matchAll(/<xf\b[^>]*>/g)].map((m) => m[0]);
  const id = Number(/numFmtId="(\d+)"/.exec(xfs[s])![1]);
  const builtin: Record<number, string> = { 0: "General", 3: "#,##0", 4: "#,##0.00" };
  if (id in builtin) return builtin[id];
  return new RegExp(`<numFmt numFmtId="${id}" formatCode="([^"]*)"`).exec(styles)![1].replace(/&quot;/g, '"');
}
function isBold(files: Map<string, string>, cellXml: string): boolean {
  const s = Number(/ s="(\d+)"/.exec(cellXml)?.[1] ?? 0);
  const styles = files.get("xl/styles.xml")!;
  const xfs = [...styles.match(/<cellXfs[\s\S]*?<\/cellXfs>/)![0].matchAll(/<xf\b[^>]*>/g)].map((m) => m[0]);
  const fonts = [...styles.match(/<fonts[\s\S]*?<\/fonts>/)![0].matchAll(/<font>[\s\S]*?<\/font>/g)].map((m) => m[0]);
  return /<b\/>/.test(fonts[Number(/fontId="(\d+)"/.exec(xfs[s])![1])]);
}

test("the file is a stored zip with the parts Excel needs, and every checksum is right", () => {
  const files = parts();
  assert.deepEqual([...files.keys()].sort(), [
    "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml",
  ]);
  assert.equal(XLSX_MIME, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
});

test("every part is well formed", () => {
  const many: Sheet[] = [sample[0], { ...sample[0], name: "Second" }];
  for (const [name, xml] of parts(many)) assertWellFormed(name, xml);
});

test("each sheet is listed in the workbook, in order, and wired to its part", () => {
  const files = parts([sample[0], { ...sample[0], name: "Second" }]);
  assert.deepEqual([...files.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]*)" sheetId="(\d+)" r:id="(rId\d+)"/g)].map((m) => m.slice(1)), [["Ageing", "1", "rId1"], ["Second", "2", "rId2"]]);
  assert.match(files.get("xl/_rels/workbook.xml.rels")!, /Id="rId2"[^>]*Target="worksheets\/sheet2\.xml"/);
  assert.match(files.get("[Content_Types].xml")!, /PartName="\/xl\/worksheets\/sheet2\.xml"/);
  assert.ok(files.has("xl/worksheets/sheet2.xml"));
});

test("text stays text, numbers stay numbers, and text that looks like a formula is never run", () => {
  const xml = sheet1([{ ...sample[0], rows: [{ patient: "=HYPERLINK(\"http://x\")", n: 2, owed: 1234.5, due: "2026-12-03" }], totals: undefined }]);
  assert.match(cell(xml, "A2"), /t="inlineStr"/);
  assert.match(cell(xml, "A2"), /<t xml:space="preserve">=HYPERLINK\(&quot;http:\/\/x&quot;\)<\/t>/);
  assert.doesNotMatch(cell(xml, "A2"), /<f>/);
  assert.match(cell(xml, "B2"), /<v>2<\/v>/);
  assert.match(cell(xml, "C2"), /<v>1234\.5<\/v>/);
  assert.doesNotMatch(cell(xml, "C2"), /t="/);
});

test("text is escaped, and characters XML forbids are dropped so the file never needs repairing", () => {
  const nasty = "Tom & Jerry <b> \"x\" 'y' a\u0001b\u0000c￾d\ud800e";
  const files = parts([{ ...sample[0], rows: [{ patient: nasty }], totals: undefined }]);
  for (const [name, xml] of files) assertWellFormed(name, xml);
  assert.match(files.get("xl/worksheets/sheet1.xml")!, /Tom &amp; Jerry &lt;b&gt; &quot;x&quot; &apos;y&apos; abcde/);
});

test("dates are real Excel dates, so they sort and filter", () => {
  const files = parts();
  const xml = files.get("xl/worksheets/sheet1.xml")!;
  assert.match(cell(xml, "D2"), /<v>46359<\/v>/, "3 December 2026");
  assert.match(cell(xml, "D3"), /<v>36526<\/v>/, "1 January 2000");
  assert.match(formatOf(files, cell(xml, "D2")), /d mmm yyyy/);
  const withTime = sheet1([{ ...sample[0], rows: [{ due: "2026-12-03T14:30" }, { due: "not a date" }], totals: undefined }]);
  assert.match(cell(withTime, "D2"), /<v>46359<\/v>/, "the time of day is dropped");
  assert.match(cell(withTime, "D3"), /t="inlineStr"/, "something that is not a date stays as it was typed");
});

test("money, counts and the header carry their formats", () => {
  const files = parts();
  const xml = files.get("xl/worksheets/sheet1.xml")!;
  assert.equal(formatOf(files, cell(xml, "C2")), "#,##0.00;(#,##0.00)");
  assert.equal(formatOf(files, cell(xml, "B2")), "#,##0");
  assert.equal(formatOf(files, cell(xml, "A2")), "General");
  assert.equal(isBold(files, cell(xml, "A1")), true, "header is bold");
  assert.equal(isBold(files, cell(xml, "A2")), false, "data is not");
});

test("the header row stays in view when you scroll", () => {
  assert.match(sheet1(), /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
});

test("the totals row sits under the data, in bold, on every column so the line runs across", () => {
  const files = parts();
  const xml = files.get("xl/worksheets/sheet1.xml")!;
  assert.match(cell(xml, "A4"), />Total</);
  assert.match(cell(xml, "C4"), /<v>2034\.5<\/v>/);
  for (const ref of ["A4", "B4", "C4", "D4"]) assert.equal(isBold(files, cell(xml, ref)), true, `${ref} is bold`);
  assert.equal(formatOf(files, cell(xml, "C4")), "#,##0.00;(#,##0.00)", "totals keep the money format");
  assert.doesNotMatch(cell(xml, "A5"), /./, "nothing below the totals");
});

test("a title and a line under it sit above the table, and the header still freezes", () => {
  const files = parts([{ ...sample[0], title: "Kingdom Faith Based Hospital", subtitle: "Unpaid invoices as at 3 Dec 2026" }]);
  const xml = files.get("xl/worksheets/sheet1.xml")!;
  assert.match(cell(xml, "A1"), />Kingdom Faith Based Hospital</);
  assert.equal(isBold(files, cell(xml, "A1")), true, "the title is bold");
  assert.match(cell(xml, "A2"), />Unpaid invoices as at 3 Dec 2026</);
  assert.equal(isBold(files, cell(xml, "A2")), false);
  assert.equal(cell(xml, "A3"), "", "a blank line, then the table");
  assert.match(cell(xml, "A4"), />Patient</);
  assert.equal(isBold(files, cell(xml, "A4")), true);
  assert.match(cell(xml, "C5"), /<v>1234\.5<\/v>/);
  assert.match(cell(xml, "A7"), />Total</, "two rows of data, so the totals are on row 7");
  assert.match(xml, /<pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"\/>/);
  for (const [name, part] of files) assertWellFormed(name, part);
});

test("without a title the table starts on row 1", () => {
  assert.match(cell(sheet1(), "A1"), />Patient</);
});

test("an empty sheet still opens, with its header", () => {
  const xml = sheet1([{ ...sample[0], rows: [], totals: undefined }]);
  assert.match(cell(xml, "A1"), />Patient</);
  assert.doesNotMatch(xml, /<row r="2"/);
});

test("numbers that are not numbers become empty cells, never the word NaN", () => {
  const xml = sheet1([{ ...sample[0], rows: [{ n: NaN, owed: Infinity, patient: null, due: undefined }], totals: undefined }]);
  assert.doesNotMatch(xml, /NaN|Infinity/);
  assert.doesNotMatch(cell(xml, "B2"), /<v>/);
});

test("column letters carry on past Z", () => {
  const columns = Array.from({ length: 28 }, (_, i) => ({ header: `H${i + 1}`, key: `k${i}`, type: "int" as const }));
  const xml = sheet1([{ name: "Wide", columns, rows: [Object.fromEntries(columns.map((c, i) => [c.key, i]))] }]);
  assert.match(cell(xml, "Z1"), />H26</);
  assert.match(cell(xml, "AA1"), />H27</);
  assert.match(cell(xml, "AB2"), /<v>27<\/v>/);
  assert.match(cell(xml, "A2"), /<v>0<\/v>/, "zero is a number, not an empty cell");
});

test("sheet names are made safe and unique", () => {
  const names = [
    "Income / area [KES]: 2026", "A".repeat(40), "Summary", "summary", "'quoted'", "", "History",
  ];
  const files = parts(names.map((name) => ({ ...sample[0], name })));
  const got = [...files.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&").replace(/&apos;/g, "'"));
  assert.equal(got.length, names.length);
  for (const n of got) {
    assert.ok(n.length >= 1 && n.length <= 31, `"${n}" is 1 to 31 characters`);
    assert.doesNotMatch(n, /[:\\/?*[\]]/, `"${n}" has no forbidden character`);
    assert.doesNotMatch(n, /^'|'$/, `"${n}" does not start or end with an apostrophe`);
  }
  assert.equal(new Set(got.map((n) => n.toLowerCase())).size, got.length, "no two names match, whatever the case");
  assert.notEqual(got[6].toLowerCase(), "history", "Excel reserves that name");
});

test("columns are sized to what is in them, within limits", () => {
  const long = "x".repeat(200);
  const xml = sheet1([{
    name: "Widths", columns: [{ header: "Short", key: "a", type: "int" }, { header: "Notes", key: "b" }, { header: "Fixed", key: "c", width: 33 }],
    rows: [{ a: 1, b: long, c: "y" }],
  }]);
  const w = [...xml.matchAll(/<col min="(\d+)" max="\d+" width="([\d.]+)" customWidth="1"\/>/g)].map((m) => Number(m[2]));
  assert.equal(w.length, 3);
  assert.ok(w[0] >= 10 && w[0] <= 14, "a small number gets a small column");
  assert.equal(w[1], 60, "long text is capped, not stretched across the screen");
  assert.equal(w[2], 33, "a width given by the caller wins");
});

test("text longer than a cell can hold is cut, not corrupted", () => {
  const xml = sheet1([{ ...sample[0], rows: [{ patient: "z".repeat(40000) }], totals: undefined }]);
  const inner = /<t xml:space="preserve">(z+)<\/t>/.exec(cell(xml, "A2"))![1];
  assert.equal(inner.length, 32767);
});

test("a workbook with no sheets is refused", () => {
  assert.throws(() => buildXlsx([]), /at least one sheet/);
});
