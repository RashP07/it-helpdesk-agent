import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { guessMapping, mappingProblem } from "@/lib/upload/columns";
import { readSheet } from "@/lib/upload/read";
import { dateOrder, parseDay } from "@/lib/upload/shared";

const csv = (text: string) => readSheet(new TextEncoder().encode(text));
const cells = (text: string) => csv(text).rows.map((r) => r.cells);

/** A zip with these files inside, as small as a zip can be. */
function zip(files: Record<string, string | Buffer>) {
  const parts: Buffer[] = [], index: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const packed = Buffer.isBuffer(content) ? content : deflateRawSync(content);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, Buffer.from(name), packed); index.push(entry, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...index, end]);
}
const book = (sheet: string, extra: Record<string, string | Buffer> = {}) => zip({
  "xl/workbook.xml": '<workbook><sheets><sheet name="A" r:id="r1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": sheet, ...extra,
});

describe("reading CSV", () => {
  it("quotes, commas and line breaks inside a cell, empty lines, and the right row numbers", () => {
    const s = csv('Name,Email\r\n"Rao, Asha",a@x.test\r\n\r\n"Dev ""D"" Mehta","d@x.test"\r\n"Two\nlines",t@x.test\r\nLast,l@x.test');
    expect(s.header).toEqual(["Name", "Email"]);
    expect(s.rows).toEqual([
      { line: 2, cells: ["Rao, Asha", "a@x.test"] }, { line: 4, cells: ['Dev "D" Mehta', "d@x.test"] },
      { line: 5, cells: ["Two lines", "t@x.test"] }, { line: 7, cells: ["Last", "l@x.test"] },
    ]);
  });
  it("semicolons, tabs, bars, Excel's own sep= line, and a title above the table", () => {
    for (const sep of [";", "\t", "|"]) expect(cells(`Name${sep}Email\nAsha, R${sep}a@x.test`)).toEqual([["Asha, R", "a@x.test"]]);
    expect(cells("sep=;\nName;Email\nAsha;a@x.test")).toEqual([["Asha", "a@x.test"]]);
    expect(csv("Staff list 2026\n\nName,Email\nAsha,a@x.test").header).toEqual(["Name", "Email"]);
  });
  it("every way Excel saves letters", () => {
    const text = "Name,Email\nZoë,z@x.test";
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    for (const bytes of [Buffer.from("\uFEFF" + text), Buffer.from(text, "latin1"), utf16]) expect(readSheet(bytes).rows[0].cells[0]).toBe("Zoë");
  });
  it("hidden characters are taken out and very long cells are cut", () => {
    expect(cells(`Name,Email\nAsha\u200B\u{E0041}\u202E Rao,${"x".repeat(5000)}`)[0]).toEqual(["Asha Rao", "x".repeat(300)]);
  });
  it("says what's wrong in words a person can act on", () => {
    expect(() => csv("")).toThrow(/empty/);
    expect(() => csv("Name,Email")).toThrow(/no rows/);
    expect(() => csv("just text")).toThrow(/No table/);
    expect(() => csv('Name,Email\n"Asha,a@x.test\nB,b@x.test')).toThrow(/opened in row 2 is never closed/);
    expect(() => csv("a,b\n" + "x,y\n".repeat(10_001))).toThrow(/more than 10,000/);
    expect(() => readSheet(new Uint8Array(2_000_001))).toThrow(/larger than 2 MB/);
    expect(() => readSheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1]))).toThrow(/password/);
    expect(() => readSheet(Buffer.from([0x89, 0x50, 0, 0, 0]))).toThrow(/doesn't look like a list/);
  });
});

describe("reading Excel", () => {
  it.each(["openpyxl", "xlsxwriter"])("a real file made by %s", (maker) => {
    const s = readSheet(readFileSync(`tests/fixtures/devices-${maker}.xlsx`));
    expect(s.header.slice(0, 5)).toEqual(["Serial number", "Model", "Assigned to", "Purchase date", "Warranty end date"]);
    expect(s.rows.map((r) => r.cells.slice(0, 3))).toEqual([["LT-1", "Dell Latitude 7450", "asha@x.test"], ["LT-2", 'Mac & "Pro" <14>', ""], ["1003", "ThinkPad — ж 漢", "dev@x.test"]]);
    expect(parseDay(s.rows[0].cells[3], "DMY")).toEqual(new Date("2025-04-01T00:00:00Z"));
    expect(parseDay(s.rows[0].cells[4], "DMY")).toEqual(new Date("2028-04-01T00:00:00Z"));
    expect(parseDay(s.rows[1].cells[4], "DMY")).toEqual(new Date("2028-06-15T00:00:00Z"));
  });
  it("a small file that unpacks to something huge is stopped", () => {
    const bomb = deflateRawSync(Buffer.alloc(200_000_000), { level: 9 });
    expect(bomb.length).toBeLessThan(2_000_000);
    expect(() => readSheet(book("", { "xl/worksheets/sheet1.xml": bomb }))).toThrow(/unpacks to far more/);
  });
  it("XML that names a file on the computer, or grows itself, is only text", () => {
    const evil = '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///C:/Windows/win.ini"><!ENTITY b "&a;&a;">]>';
    const s = readSheet(book(`${evil}<sheetData><row r="1"><c t="inlineStr"><is><t>Name</t></is></c><c t="inlineStr"><is><t>Email</t></is></c></row><row r="2"><c t="inlineStr"><is><t>&a;&b;</t></is></c><c t="str"><f>HYPERLINK("http://evil")</f><v>shown</v></c></row></sheetData>`));
    expect(s.rows[0].cells).toEqual(["&a;&b;", "shown"]);
  });
  it("broken files give a message, never a crash", () => {
    const good = readFileSync("tests/fixtures/devices-openpyxl.xlsx");
    for (const bad of [Buffer.from("PK"), Buffer.from("PK\x03\x04 nothing"), good.subarray(0, good.length - 40), zip({ "readme.txt": "hi" }), book("<sheetData>")]) {
      expect(() => readSheet(bad)).toThrow(/Excel|sheet|list/);
    }
    // Any byte changed: it reads, or says it can't.
    for (let i = 0; i < 300; i++) {
      const b = Buffer.from(good); b[Math.floor((i / 300) * b.length)] ^= 0xff;
      try { readSheet(b); } catch (e) { expect((e as Error).constructor.name).toBe("BadFile"); }
    }
  });
});

describe("which column is which", () => {
  it("knows the names HR systems use, and never picks a private email", () => {
    const m = guessMapping("people", ["Emp ID", "Personal Email", "First Name", "Last Name", "Official Email", "Designation", "Dept.", "Reporting Manager Email", "Work Location", "Phone"]);
    expect(m).toMatchObject({ number: 0, firstName: 2, lastName: 3, email: 4, title: 5, department: 6, manager: 7, location: 8 });
    expect(guessMapping("devices", ["Asset Tag", "Service Tag", "Device Model", "Assigned User", "Warranty Expiry"])).toMatchObject({ serial: 1, model: 2, owner: 3, warranty: 4, purchased: null });
    expect(guessMapping("access", ["User", "Application"])).toEqual({ person: 0, app: 1 });
  });
  it("says what is missing", () => {
    expect(mappingProblem("people", { email: 0 }, 3)).toMatch(/Full name/);
    expect(mappingProblem("people", { email: 0, name: 0 }, 3)).toMatch(/twice/);
    expect(mappingProblem("people", { email: 9, name: 0 }, 3)).toMatch(/isn't in the file/);
    expect(mappingProblem("people", { email: 1, name: 0 }, 3)).toBeNull();
  });
});

describe("dates", () => {
  it("works out day-month or month-day from the column, and asks when it can't", () => {
    expect(dateOrder(["03/04/2026", "25/12/2026"])).toBe("DMY");
    expect(dateOrder(["03/04/2026", "12/25/2026"])).toBe("MDY");
    expect(dateOrder(["03/04/2026"])).toBe("UNCLEAR");
    expect(dateOrder(["2026-04-03", "45748", ""])).toBe("NONE");
  });
  it("reads the usual ways to write a date, and refuses days that don't exist", () => {
    const iso = (t: string, o: "DMY" | "MDY" = "DMY") => parseDay(t, o)?.toISOString().slice(0, 10) ?? null;
    for (const t of ["2026-04-03", "2026-04-03T00:00:00Z", "3/4/2026", "03.04.26", "3 Apr 2026", "3-April-2026", "Apr 3, 2026", "46115"]) expect(iso(t), t).toBe("2026-04-03");
    expect(iso("4/3/2026", "MDY")).toBe("2026-04-03");
    for (const t of ["31/02/2026", "soon", "0", "12/12/1800", "3 Foo 2026"]) expect(iso(t), t).toBeNull();
  });
});
