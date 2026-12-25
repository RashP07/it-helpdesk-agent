// Reads an uploaded list (CSV or Excel) into rows of text. The file comes from outside, so:
// - its size, rows, columns and cells are limited, and so is what a compressed file may unpack to,
// - it's recognised by its content, not its name,
// - every cell is plain text here: formulas aren't run, and only their last saved result is read,
// - it's never written to disk or kept.

import { inflateRawSync } from "node:zlib";
import { label } from "@/lib/text";

export const MAX_BYTES = 2_000_000;
export const MAX_ROWS = 10_000;
const MAX_COLUMNS = 60;
const MAX_CELL = 300;
const MAX_UNPACKED = 40_000_000;

/** Something the person can fix. The message is shown to them. */
export class BadFile extends Error {}
const bad = (message: string): never => { throw new BadFile(message); };

export type Row = { line: number; cells: string[] };
export type Sheet = { header: string[]; rows: Row[] };

export function readSheet(bytes: Uint8Array): Sheet {
  if (bytes.length === 0) bad("The file is empty.");
  if (bytes.length > MAX_BYTES) bad("The file is larger than 2 MB. Split it into smaller files, or remove columns you don't need.");
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x);
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) bad("This is an old Excel file (.xls) or has a password. Save it as .xlsx without a password, or as CSV.");
  const all = starts(0x50, 0x4b) ? readXlsx(Buffer.from(bytes)) : readCsv(decode(bytes));

  const rows = all.map((r) => ({ line: r.line, cells: r.cells.slice(0, MAX_COLUMNS).map((c) => label(c, MAX_CELL)) })).filter((r) => r.cells.some(Boolean));
  // Some exports have a title above the table: the header is the first row with at least two filled cells.
  const at = rows.findIndex((r) => r.cells.filter(Boolean).length >= 2);
  if (at < 0) return bad("No table found. The first row should have the column names, such as Name and Email.");
  const body = rows.slice(at + 1);
  if (!body.length) bad("There are column names but no rows under them.");
  if (body.length > MAX_ROWS) bad(`The list has more than ${MAX_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files.`);
  return { header: rows[at].cells, rows: body };
}

// ---------------------------------------------------------------- CSV

/** Excel saves CSV as UTF-8, UTF-16 or the old Windows alphabet, depending on the menu item chosen. */
function decode(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) return bad("This doesn't look like a list. Use a CSV or Excel (.xlsx) file.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Commas, semicolons (many European Excels), tabs or bars: whichever the first line uses most. */
function separatorOf(text: string) {
  let quoted = false;
  const seen: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  let any = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "\n" && any) break;
    else if (!quoted && ch in seen) seen[ch]++;
    if (ch.trim()) any = true;
  }
  return Object.entries(seen).sort((a, b) => b[1] - a[1])[0][0];
}

function readCsv(raw: string): Row[] {
  let text = raw.replace(/^\uFEFF/, "");
  let line = 1;
  const told = /^sep=(.)\r?\n/i.exec(text); // Excel's own way to name the separator
  if (told) { text = text.slice(told[0].length); line = 2; }
  const sep = told?.[1] ?? separatorOf(text);
  const rows: Row[] = [];
  let cells: string[] = [], cell = "", quoted = false, startLine = line;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim())) rows.push({ line: startLine, cells });
    cells = []; cell = "";
    if (rows.length > MAX_ROWS + 50) bad(`The list has more than ${MAX_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files.`);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { cell += ch; if (ch === "\n") line++; }
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ""; }
    else if (ch === sep) { cells.push(cell); cell = ""; }
    else if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) { endRow(); line++; startLine = line; }
    else if (ch !== "\r") cell += ch;
  }
  if (quoted) bad(`A quotation mark (") opened in row ${startLine} is never closed, so the rest can't be read.`);
  if (cell || cells.length) endRow();
  return rows;
}

// ---------------------------------------------------------------- Excel (.xlsx): a zip file with XML inside

const NOT_EXCEL = "This Excel file can't be read. Open it in Excel, save it as CSV, and upload that.";

function readXlsx(zip: Buffer): Row[] {
  const part = unzip(zip);
  const workbook = part("xl/workbook.xml") ?? bad(NOT_EXCEL);
  const targets = new Map<string, string>();
  for (const t of tags(part("xl/_rels/workbook.xml.rels") ?? "")) if (t.name === "Relationship" && !t.close) targets.set(attr(t.attrs, "Id"), attr(t.attrs, "Target"));

  const strings: string[] = [];
  let si = "", inText = false, phonetic = false;
  for (const t of tags(part("xl/sharedStrings.xml") ?? "")) {
    if (inText) si += t.before;
    if (t.name === "si") { if (t.close) strings.push(si); else { si = ""; if (t.self) strings.push(""); } }
    else if (t.name === "rPh") phonetic = !t.close; // how to pronounce it: not part of the text
    else if (t.name === "t") inText = !t.close && !t.self && !phonetic;
  }

  // The first visible sheet that has something in it.
  for (const t of tags(workbook)) {
    if (t.name !== "sheet" || t.close || /hidden/i.test(attr(t.attrs, "state"))) continue;
    const target = targets.get(attr(t.attrs, "id")) ?? "";
    const xml = part(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    const rows = xml ? sheetRows(xml, strings) : [];
    if (rows.length) return rows;
  }
  return bad("No filled sheet found in this Excel file.");
}

function sheetRows(xml: string, strings: string[]): Row[] {
  const rows: Row[] = [];
  let row: Row | null = null, column = 0, type = "", value = "", reading = false;
  for (const t of tags(xml)) {
    if (reading) value += t.before;
    if (t.name === "row") {
      if (t.close || t.self) { if (row?.cells.some((c) => c?.trim())) rows.push({ line: row.line, cells: Array.from(row.cells, (c) => c ?? "") }); row = null; }
      else { row = { line: Number(attr(t.attrs, "r")) || rows.length + 1, cells: [] }; column = -1; }
      if (rows.length > MAX_ROWS + 50) bad(`The list has more than ${MAX_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files.`);
    } else if (t.name === "c" && row) {
      if (!t.close) { column = columnOf(attr(t.attrs, "r")) ?? column + 1; type = attr(t.attrs, "t"); value = ""; }
      if ((t.close || t.self) && column < MAX_COLUMNS) row.cells[column] = cellText(type, value, strings);
    } else if (t.name === "v" || t.name === "t") reading = !t.close && !t.self;
  }
  return rows;
}

function cellText(type: string, value: string, strings: string[]) {
  if (type === "s") return strings[Number(value)] ?? "";
  if (type === "e") return ""; // #N/A and friends
  if (type === "b") return value === "1" ? "TRUE" : "FALSE";
  if (type === "" || type === "n") {
    const n = Number(value);
    if (value && Number.isFinite(n) && /e/i.test(value)) return String(n); // 1.0E+5
  }
  return value;
}

/** "AB12" → 27 */
function columnOf(ref: string) {
  const letters = /^[A-Z]{1,3}/.exec(ref)?.[0];
  return letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : undefined;
}

type Tag = { name: string; attrs: string; close: boolean; self: boolean; before: string };

/** Walks XML once from start to end. Doesn't follow anything the file declares, such as its own entities. */
function* tags(xml: string): Generator<Tag> {
  let at = 0, before = "";
  while (true) {
    const lt = xml.indexOf("<", at);
    if (lt < 0) return;
    before += unescape(xml.slice(at, lt));
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt);
      if (end < 0) return;
      before += xml.slice(lt + 9, end);
      at = end + 3;
      continue;
    }
    const comment = xml.startsWith("<!--", lt);
    const gt = xml.indexOf(comment ? "-->" : ">", lt);
    if (gt < 0) return;
    at = gt + (comment ? 3 : 1);
    if (comment || xml[lt + 1] === "?" || xml[lt + 1] === "!") continue;
    const close = xml[lt + 1] === "/";
    const self = xml[gt - 1] === "/";
    const inside = xml.slice(lt + (close ? 2 : 1), self ? gt - 1 : gt);
    const space = inside.search(/\s/);
    const full = space < 0 ? inside : inside.slice(0, space);
    yield { name: full.slice(full.indexOf(":") + 1), attrs: space < 0 ? "" : inside.slice(space), close, self, before };
    before = "";
  }
}

function attr(attrs: string, name: string) {
  const m = new RegExp(`(?:^|[\\s:])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return unescape(m?.[1] ?? m?.[2] ?? "");
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescape(text: string) {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,4}));/gi, (whole, dec, hex, name) => {
    if (name) return NAMED[name] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** Gives the named files inside a zip, unpacking at most MAX_UNPACKED in total, whatever the zip claims. */
function unzip(zip: Buffer) {
  let end = zip.length - 22;
  const lowest = Math.max(0, end - 65_535);
  while (end >= lowest && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < lowest) bad(NOT_EXCEL);
  const files = new Map<string, { method: number; size: number; at: number }>();
  let budget = MAX_UNPACKED;
  try {
    let at = zip.readUInt32LE(end + 16);
    for (let i = zip.readUInt16LE(end + 10); i > 0 && files.size < 2000; i--) {
      if (zip.readUInt32LE(at) !== 0x02014b50) bad(NOT_EXCEL);
      const [name, extra, note] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
      files.set(zip.toString("utf8", at + 46, at + 46 + name), { method: zip.readUInt16LE(at + 10), size: zip.readUInt32LE(at + 20), at: zip.readUInt32LE(at + 42) });
      at += 46 + name + extra + note;
    }
  } catch (err) {
    if (err instanceof BadFile) throw err;
    bad(NOT_EXCEL);
  }
  return (name: string): string | null => {
    const f = files.get(name);
    if (!f) return null;
    try {
      const start = f.at + 30 + zip.readUInt16LE(f.at + 26) + zip.readUInt16LE(f.at + 28);
      const packed = zip.subarray(start, start + f.size);
      const data = f.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, budget) });
      budget -= data.length;
      return data.toString("utf8");
    } catch (err) {
      return bad((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "This Excel file unpacks to far more than a list should. Save only the list as CSV and upload that." : NOT_EXCEL);
    }
  };
}
