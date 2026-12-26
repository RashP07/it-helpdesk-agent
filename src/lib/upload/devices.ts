// Uploading the list of laptops and other devices. Recognised by serial number. A device whose owner we
// can't find still comes in, without an owner, and waits in the "to fix" list.

import { randomUUID } from "node:crypto";
import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { isoDay } from "@/lib/cover";
import { dbFor, type OrgTx } from "@/lib/db";
import { DEVICE_TYPE_NAME, type DeviceType } from "@/lib/domain";
import { canOpenPage } from "@/lib/permissions";
import { label, same } from "@/lib/text";
import { mappingProblem, reader } from "./columns";
import { dateOrder, fingerprintOf, finder, fixLine, inParts, list, parseDay, publicPart, type Fix, type Input, type Preview } from "./shared";

export const devicesAdmin = (actor: CurrentUser) => (canOpenPage(actor, "devices") ? null : "Only IT admins and company admins can change devices.");

/** From the type column, or the model when there's no type. */
export function typeOf(text: string): DeviceType | null {
  const t = same(text);
  if (/monitor|display|screen/.test(t)) return "MONITOR";
  if (/ipad|tablet|surface go|galaxy tab/.test(t)) return "TABLET";
  if (/iphone|phone|mobile|pixel|galaxy [sa]\d/.test(t)) return "PHONE";
  if (/laptop|notebook|macbook|chromebook|thinkpad|latitude|elitebook|probook|xps|zenbook|ideapad|surface/.test(t)) return "LAPTOP";
  return null;
}

type Values = { model: string; type: DeviceType; ownerId: string | null; purchasedAt: Date | null; warrantyEndsAt: Date | null };
type Plan = Preview & { added: (Values & { id: string; serial: string })[]; updates: { id: string; serial: string; data: Partial<Values>; said: string[] }[]; fixes: Fix[]; inFile: string[] };

export async function planDevices(c: OrgTx, actor: CurrentUser, { rows, mapping, options, fileName }: Input): Promise<Plan> {
  const problem = devicesAdmin(actor) ?? mappingProblem("devices", mapping, 60);
  const cell = reader(mapping);
  const [here, people] = await Promise.all([
    c.device.findMany(),
    c.employee.findMany({ select: { id: true, name: true, email: true, employeeNumber: true, active: true, startsOn: true } }),
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const bySerial = new Map(here.map((d) => [same(d.serial), d]));
  const find = finder(people.map((p) => ({ ...p, active: p.active || !!p.startsOn, number: p.employeeNumber })), options.byName);
  const order = dateOrder(rows.flatMap((r) => [cell(r, "purchased"), cell(r, "warranty")]));
  const dates = options.dates ?? (order === "MDY" ? "MDY" : "DMY");

  const fixes: Fix[] = [];
  const added: Plan["added"] = [];
  const updates: Plan["updates"] = [];
  const seen = new Map<string, { line: number; text: string }>();
  let repeated = 0, guessed = 0, spare = 0;
  for (const row of problem ? [] : rows) {
    const serial = label(cell(row, "serial"), 80);
    const model = label(cell(row, "model"));
    const wrong = (problem: string, written = serial) => { fixes.push({ kind: "ROW", line: row.line, about: serial || model || "no serial number", written, problem }); };
    if (!serial) { wrong("There's no serial number, so it can't be added.", model); continue; }
    const text = JSON.stringify(row.cells);
    const earlier = seen.get(same(serial));
    if (earlier) { if (earlier.text === text) repeated++; else wrong(`Row ${earlier.line} has the same serial number. That row was used.`); continue; }
    seen.set(same(serial), { line: row.line, text });
    const old = bySerial.get(same(serial));
    if (!old && !model) { wrong("There's no model."); continue; }

    const writtenType = cell(row, "type");
    const type = writtenType ? (typeOf(writtenType) ?? "OTHER") : typeOf(model);
    if (!old && !type) guessed++;
    const day = (field: string, what: string) => {
      const written = cell(row, field);
      if (!written) return null;
      const d = parseDay(written, dates);
      if (!d) wrong(`"${written}" isn't a date, so ${what} was left as it was.`, written);
      return d;
    };
    const purchasedAt = day("purchased", "the day it was bought"), warrantyEndsAt = day("warranty", "the warranty");
    const writtenOwner = cell(row, "owner");
    const owner = writtenOwner ? find.find(writtenOwner) : null;
    if (typeof owner === "string") fixes.push({ kind: "OWNER", line: row.line, about: `${serial}, ${model || old?.model}`, written: writtenOwner, problem: owner, serial });
    const ownerId = owner && typeof owner !== "string" ? owner.id : null;

    if (!old) {
      if (!writtenOwner) spare++;
      added.push({ id: `row:${row.line}`, serial, model, type: type ?? "LAPTOP", ownerId, purchasedAt, warrantyEndsAt });
      continue;
    }
    // An empty cell never wipes what we know.
    const data: Partial<Values> = {};
    const said: string[] = [];
    const date = (d: Date | null) => (d ? isoDay(d) : "not known");
    if (model && model !== old.model) { data.model = model; said.push(`Model: ${old.model} → ${model}`); }
    if (writtenType && type !== old.type) { data.type = type!; said.push(`Type: ${DEVICE_TYPE_NAME[old.type as DeviceType]} → ${DEVICE_TYPE_NAME[type!]}`); }
    if (purchasedAt && +purchasedAt !== +(old.purchasedAt ?? 0)) { data.purchasedAt = purchasedAt; said.push(`Bought: ${date(old.purchasedAt)} → ${date(purchasedAt)}`); }
    if (warrantyEndsAt && +warrantyEndsAt !== +(old.warrantyEndsAt ?? 0)) { data.warrantyEndsAt = warrantyEndsAt; said.push(`Warranty: ${date(old.warrantyEndsAt)} → ${date(warrantyEndsAt)}`); }
    if (ownerId && ownerId !== old.ownerId) { data.ownerId = ownerId; said.push(`Who has it: ${(old.ownerId && names.get(old.ownerId)) || "nobody"} → ${names.get(ownerId)}`); }
    if (said.length) updates.push({ id: old.id, serial: old.serial, data, said });
  }

  const missing = here.filter((d) => !seen.has(same(d.serial)));
  const askDates = order === "UNCLEAR";
  const problems = problem ? [problem] : [];
  if (askDates && !options.dates) problems.push("Say how the dates are written, then check again.");
  const lists = [
    list("New here", "info", added.map((d) => `${d.serial}, ${d.model}, ${d.ownerId ? names.get(d.ownerId) : "nobody has it"}${d.warrantyEndsAt ? `, warranty until ${isoDay(d.warrantyEndsAt)}` : ""}`)),
    list("Changes", "info", updates.map((u) => `${u.serial}: ${u.said.join("; ")}`)),
    list("Will wait in your “to fix” list", "warning", fixes.map(fixLine)),
    list("Here, but not in the file. Nothing happens to them", "neutral", missing.map((d) => `${d.serial}, ${d.model}`)),
  ].filter((l) => l.total);
  const note = (title: string, n: number) => { if (n) lists.push(list(title, "neutral", [`${n} ${n === 1 ? "row" : "rows"}`])); };
  note("Nobody named: they come in as spares", spare);
  note("No type in the file: counted as laptops", guessed);
  note("Exact copies of an earlier row were skipped", repeated);
  return {
    added, updates, fixes, inFile: here.filter((d) => seen.has(same(d.serial))).map((d) => d.id), problems, questions: [], lists, names: find.fits, askDates,
    counts: [{ label: "new", n: added.length }, { label: "changed", n: updates.length }, { label: "the same", n: here.length - missing.length - updates.length }, { label: "to fix", n: fixes.length }, { label: "not in the file", n: missing.length }],
    ready: added.length + updates.length,
    fingerprint: fingerprintOf([fileName, added, updates, fixes, problems, missing.length]),
  };
}

export const applyDevices = (actor: CurrentUser, input: Input, fingerprint: string): Promise<Result> =>
  change(actor, "upload_devices", { file: input.fileName, rows: input.rows.length }, { notAllowed: devicesAdmin(actor), clash: "A device with one of these serial numbers was added a moment ago. Check the list again.", timeoutMs: 120_000 }, async (tx) => {
    const p = await planDevices(tx, actor, input);
    if (p.problems.length) refuse(p.problems.join(" "));
    if (p.fingerprint !== fingerprint) refuse("Something changed since you checked the list. Check it again before bringing devices in.");
    const rows = p.added.map((d) => ({ ...d, id: randomUUID() }));
    for (const part of inParts(rows)) await tx.device.createMany({ data: part });
    for (const u of p.updates) await tx.device.update({ where: { id: u.id }, data: u.data });
    const idOf = new Map([...rows, ...(await tx.device.findMany({ select: { id: true, serial: true } }))].map((d) => [same(d.serial), d.id]));
    await tx.fixItem.deleteMany({ where: { upload: "DEVICES", kind: "ROW" } });
    for (const part of inParts(p.inFile)) await tx.fixItem.deleteMany({ where: { upload: "DEVICES", kind: "OWNER", deviceId: { in: part } } });
    for (const part of inParts(p.fixes)) await tx.fixItem.createMany({ data: part.map(({ serial, ...f }) => ({ ...f, upload: "DEVICES", deviceId: serial ? idOf.get(same(serial))! : null })) });
    return {
      message: `Brought in ${rows.length} new ${rows.length === 1 ? "device" : "devices"} and updated ${p.updates.length}.${p.fixes.length ? ` ${p.fixes.length} thing(s) to fix.` : ""}`,
      record: { file: input.fileName, rows: input.rows.length, added: rows.map((d) => d.serial), changed: p.updates.map((u) => `${u.serial}: ${u.said.join("; ")}`), toFix: p.fixes.length },
    };
  });

export const previewDevices = async (actor: CurrentUser, input: Input) => publicPart(await planDevices(dbFor(actor.org.id), actor, input));

// ---------------------------------------------------------------- One device, by hand

export type DeviceInput = { id: string | null; serial: string; model: string; type: DeviceType; ownerId: string | null; purchased: string | null; warranty: string | null };

export const saveDevice = (actor: CurrentUser, input: DeviceInput): Promise<Result> =>
  change(actor, input.id ? "device_edit" : "device_add", input, { notAllowed: devicesAdmin(actor), clash: "Another device already has that serial number." }, async (tx) => {
    const serial = label(input.serial, 80), model = label(input.model);
    if (!serial) refuse("Enter the serial number.");
    if (!model) refuse("Enter the model.");
    const day = (text: string | null, what: string) => (text ? (parseDay(text, "DMY") ?? refuse(`Enter a real date for ${what}.`)) : null);
    const purchasedAt = day(input.purchased, "when it was bought"), warrantyEndsAt = day(input.warranty, "the end of the warranty");
    const old = input.id ? ((await tx.device.findUnique({ where: { id: input.id } })) ?? refuse("That device doesn't exist.")) : null;
    // "AB-1" and "ab-1" are the same laptop.
    const others = await tx.device.findMany({ select: { id: true, serial: true } });
    if (others.some((d) => d.id !== old?.id && same(d.serial) === same(serial))) refuse("Another device already has that serial number.");
    const owner = input.ownerId ? await tx.employee.findUnique({ where: { id: input.ownerId } }) : null;
    // Someone who left can still have a laptop to give back, but nobody gives them a new one.
    // Someone who starts later can: it gets prepared before their first day.
    if (input.ownerId && !owner?.active && !owner?.startsOn && input.ownerId !== old?.ownerId) refuse("Choose someone who works here.");
    const data = { serial, model, type: input.type, ownerId: input.ownerId, purchasedAt, warrantyEndsAt };
    if (old) await tx.device.update({ where: { id: old.id }, data });
    else await tx.device.create({ data });
    if (old && owner) await tx.fixItem.deleteMany({ where: { deviceId: old.id, kind: "OWNER" } });
    return `${old ? "Saved" : "Added"} ${serial} (${model}), ${owner ? `with ${owner.name}` : "with nobody"}.`;
  });

export const removeDevice = (actor: CurrentUser, id: string): Promise<Result> =>
  change(actor, "device_remove", { id }, { notAllowed: devicesAdmin(actor) }, async (tx) => {
    const d = (await tx.device.findUnique({ where: { id }, include: { owner: true } })) ?? refuse("That device doesn't exist.");
    await tx.device.deleteMany({ where: { id } });
    return `Removed ${d.serial} (${d.model})${d.owner ? `, which ${d.owner.name} had` : ""}.`;
  });
