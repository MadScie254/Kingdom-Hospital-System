/**
 * A small writer for .xlsx files, so the reports can be opened in Excel (and Sheets, Numbers, LibreOffice).
 *
 * It is written by hand, not taken from a library, because the Worker has a hard size limit on the free plan and a
 * spreadsheet library would use most of what is left. An .xlsx file is a zip of XML parts. This writer stores the parts
 * uncompressed (no deflate needed, and the files are small), writes text as inline strings, and gives each column a
 * type: text, whole numbers, money, or a date. Dates are real Excel dates, so they sort and filter.
 * Text is never a formula: an inline string that starts with "=" is shown as it is, not run.
 */
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export type ColumnType = "text" | "int" | "money" | "date";
export type CellValue = string | number | null | undefined;
export type Column = { header: string; key: string; type?: ColumnType; width?: number };
export type Sheet = {
  name: string;
  /** Printed in bold above the table, with a line under it (what and when), so a sheet passed round still says what it is. */
  title?: string;
  subtitle?: string;
  columns: Column[];
  rows: Record<string, CellValue>[];
  /** A bold line under the data, with a rule above it. */
  totals?: Record<string, CellValue>;
};

// ---------- text ----------
/** Drops what XML 1.0 cannot hold (most control characters, U+FFFE, U+FFFF, half of a surrogate pair), then escapes. */
function xmlText(value: string): string {
  const s = value.slice(0, 32767); // the most a cell can hold
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { out += s[i] + s[i + 1]; i++; }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffe || c === 0xffff) continue;
    out += s[i];
  }
  return out.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
const xmlAttr = xmlText;

const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// ---------- styles ----------
// cellXfs, in order: 0 text, 1 whole number, 2 money, 3 date, 4 header, 5 header (right), 6 to 9 the same four for the totals row, 10 title.
const BODY_STYLE: Record<ColumnType, number> = { text: 0, int: 1, money: 2, date: 3 };
const TOTAL_STYLE: Record<ColumnType, number> = { text: 6, int: 7, money: 8, date: 9 };
const HEADER_LEFT = 4, HEADER_RIGHT = 5, TITLE = 10;

const STYLES = `${HEAD}<styleSheet xmlns="${NS}">
<numFmts count="2"><numFmt numFmtId="164" formatCode="d mmm yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00;(#,##0.00)"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="14"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color auto="1"/></top><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="11">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="3" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="165" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// ---------- cells ----------
const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Days since 30 December 1899, which is how Excel counts. Returns null for anything that is not a real calendar day. */
function excelDate(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms / 86400000 + 25569;
}

function cellXml(ref: string, value: CellValue, type: ColumnType, total: boolean, headerStyle?: number): string {
  const s = headerStyle ?? (total ? TOTAL_STYLE[type] : BODY_STYLE[type]);
  const blank = value === null || value === undefined || value === "" || (typeof value === "number" && !Number.isFinite(value));
  if (blank) return headerStyle !== undefined || total ? `<c r="${ref}" s="${s}"/>` : "";
  if (typeof value === "number") return `<c r="${ref}" s="${s}"><v>${value === 0 ? 0 : value}</v></c>`;
  if (type === "date") {
    const serial = excelDate(value);
    if (serial !== null) return `<c r="${ref}" s="${s}"><v>${serial}</v></c>`;
  }
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

/** Wide enough for what is in the column, never narrower than 10 or wider than 60. */
function widthOf(col: Column, values: CellValue[]): number {
  if (col.width) return col.width;
  const grouped = (digits: number) => digits + Math.floor((digits - 1) / 3);
  const shown = (v: CellValue): number => {
    if (v === null || v === undefined) return 0;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return 0;
      const whole = String(Math.trunc(Math.abs(v))).length;
      return grouped(whole) + (col.type === "money" ? 3 : 0) + (v < 0 ? 2 : 0);
    }
    if (col.type === "date" && excelDate(v) !== null) return 11;
    return v.length > 120 ? v.length : v.split(/\r?\n/).reduce((a, line) => Math.max(a, line.length), 0);
  };
  let longest = col.header.length + 1;
  for (const v of values) longest = Math.max(longest, shown(v)); // a loop, not Math.max(...values): a year of payments is a lot of arguments
  return Math.min(60, Math.max(10, longest + 2));
}

function sheetXml(sheet: Sheet, first: boolean): string {
  const cols = sheet.columns;
  const type = (c: Column): ColumnType => c.type ?? "text";
  const line = (n: number, cells: string[]) => {
    const body = cells.join("");
    return body ? `<row r="${n}">${body}</row>` : `<row r="${n}"/>`;
  };
  // With a title: row 1 the title, row 2 the line under it, row 3 empty, row 4 the header. Without: the header is row 1.
  const head = sheet.title ? 4 : 1;
  const rows: string[] = [];
  if (sheet.title) {
    rows.push(line(1, [cellXml("A1", sheet.title, "text", false, TITLE)]));
    rows.push(line(2, [cellXml("A2", sheet.subtitle, "text", false)]));
  }
  rows.push(line(head, cols.map((c, i) => cellXml(`${colName(i)}${head}`, c.header, "text", false, type(c) === "text" ? HEADER_LEFT : HEADER_RIGHT))));
  sheet.rows.forEach((r, k) => { const n = head + 1 + k; rows.push(line(n, cols.map((c, i) => cellXml(`${colName(i)}${n}`, r[c.key], type(c), false)))); });
  if (sheet.totals) {
    const n = head + 1 + sheet.rows.length;
    rows.push(line(n, cols.map((c, i) => cellXml(`${colName(i)}${n}`, sheet.totals![c.key], type(c), true))));
  }
  const widths = cols.map((c) => widthOf(c, [...sheet.rows.map((r) => r[c.key]), sheet.totals?.[c.key]]));
  return `${HEAD}<worksheet xmlns="${NS}">
<sheetViews><sheetView${first ? ' tabSelected="1"' : ""} workbookViewId="0"><pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>
<sheetData>${rows.join("\n")}</sheetData>
</worksheet>`;
}

// ---------- sheet names ----------
/** Excel allows 31 characters, none of : \ / ? * [ ], no apostrophe at either end, no repeats (any case), and not "History". */
function sheetNames(raw: string[]): string[] {
  const used = new Set<string>(["history"]);
  return raw.map((name, i) => {
    const base = name.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31).replace(/^['\s]+|['\s]+$/g, "") || `Sheet${i + 1}`;
    let pick = base;
    for (let n = 2; used.has(pick.toLowerCase()); n++) {
      const tail = ` ${n}`;
      pick = base.slice(0, 31 - tail.length).replace(/['\s]+$/, "") + tail;
    }
    used.add(pick.toLowerCase());
    return pick;
  });
}

// ---------- zip (stored, no compression) ----------
let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(parts: [name: string, text: string][]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const files = parts.map(([name, text]) => {
    const data = enc.encode(text);
    return { name: enc.encode(name), data, crc: crc32(data), at: 0 };
  });
  const local = files.reduce((a, f) => a + 30 + f.name.length + f.data.length, 0);
  const central = files.reduce((a, f) => a + 46 + f.name.length, 0);
  const out = new Uint8Array(local + central + 22);
  const dv = new DataView(out.buffer);
  const DOS_DATE = 0x21; // 1 January 1980: the same bytes every time, so the same report is the same file
  let p = 0;
  for (const f of files) {
    f.at = p;
    dv.setUint32(p, 0x04034b50, true);
    dv.setUint16(p + 4, 20, true);
    dv.setUint16(p + 10, 0, true);
    dv.setUint16(p + 12, DOS_DATE, true);
    dv.setUint32(p + 14, f.crc, true);
    dv.setUint32(p + 18, f.data.length, true);
    dv.setUint32(p + 22, f.data.length, true);
    dv.setUint16(p + 26, f.name.length, true);
    out.set(f.name, p + 30);
    out.set(f.data, p + 30 + f.name.length);
    p += 30 + f.name.length + f.data.length;
  }
  const start = p;
  for (const f of files) {
    dv.setUint32(p, 0x02014b50, true);
    dv.setUint16(p + 4, 20, true);
    dv.setUint16(p + 6, 20, true);
    dv.setUint16(p + 14, DOS_DATE, true);
    dv.setUint32(p + 16, f.crc, true);
    dv.setUint32(p + 20, f.data.length, true);
    dv.setUint32(p + 24, f.data.length, true);
    dv.setUint16(p + 28, f.name.length, true);
    dv.setUint32(p + 42, f.at, true);
    out.set(f.name, p + 46);
    p += 46 + f.name.length;
  }
  dv.setUint32(p, 0x06054b50, true);
  dv.setUint16(p + 8, files.length, true);
  dv.setUint16(p + 10, files.length, true);
  dv.setUint32(p + 12, p - start, true);
  dv.setUint32(p + 16, start, true);
  return out;
}

// ---------- the workbook ----------
export function buildXlsx(sheets: Sheet[]): Uint8Array<ArrayBuffer> {
  if (sheets.length === 0) throw new Error("A workbook needs at least one sheet.");
  const names = sheetNames(sheets.map((s) => s.name));
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
  const parts: [string, string][] = [
    ["[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n")}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`],
    ["_rels/.rels", `${HEAD}<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}">
<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>
<sheets>${names.map((n, i) => `<sheet name="${xmlAttr(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
</workbook>`],
    ["xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="${rels}">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("\n")}
<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/>
</Relationships>`],
    ["xl/styles.xml", STYLES],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, i === 0)]),
  ];
  return zip(parts);
}
