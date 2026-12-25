"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { Result } from "@/lib/change";
import { DEVICE_TYPES } from "@/lib/domain";
import { canOpenPage } from "@/lib/permissions";
import { label } from "@/lib/text";
import { applyAccess, previewAccess } from "@/lib/upload/access";
import { guessMapping, type Kind, type Mapping } from "@/lib/upload/columns";
import { applyDevices, previewDevices, removeDevice, saveDevice } from "@/lib/upload/devices";
import { dismissFixes, fixManagers, fixOwners } from "@/lib/upload/fix";
import { applyPeople, previewPeople } from "@/lib/upload/people";
import { BadFile, MAX_BYTES, readSheet } from "@/lib/upload/read";
import type { Input, Preview } from "@/lib/upload/shared";

// The file is read from memory in each step and never stored. Who is uploading comes from the session, and
// the rules in src/lib/upload check again what they may do.

const PREVIEW = { people: previewPeople, devices: previewDevices, access: previewAccess };
const APPLY = { people: applyPeople, devices: applyDevices, access: applyAccess };

const Step = z.object({
  kind: z.enum(["people", "devices", "access"]),
  mapping: z.record(z.string().max(20), z.number().int().min(0).max(60).nullable()).optional(),
  options: z.object({ answers: z.record(z.string().max(320), z.string().max(64)), byName: z.boolean(), dates: z.enum(["DMY", "MDY"]).nullable() }).optional(),
  fingerprint: z.string().max(64).optional(),
});
export type Step = z.infer<typeof Step>;

const SIGNED_OUT = "Your session ended. Please sign in again.";

async function readStep(form: FormData): Promise<{ user: CurrentUser; step: Step; fileName: string; sheet: ReturnType<typeof readSheet> } | { problem: string }> {
  const user = await getCurrentUser();
  if (!user) return { problem: SIGNED_OUT };
  if (!canOpenPage(user, "people")) return { problem: "Only IT admins and company admins can upload lists." };
  const file = form.get("file");
  const raw = form.get("step");
  let step: Step;
  try { step = Step.parse(JSON.parse(typeof raw === "string" ? raw.slice(0, 900_000) : "")); } catch { return { problem: "Some choices couldn't be read. Choose the file again." }; }
  if (!(file instanceof File)) return { problem: "Choose a file first." };
  if (file.size > MAX_BYTES) return { problem: "The file is larger than 2 MB. Split it into smaller files." };
  try {
    return { user, step, fileName: label(file.name, 120), sheet: readSheet(new Uint8Array(await file.arrayBuffer())) };
  } catch (err) {
    if (err instanceof BadFile) return { problem: err.message };
    throw err;
  }
}

export type Opened = { ok: false; message: string } | { ok: true; header: string[]; sample: string[][]; rows: number; mapping: Mapping };

/** Step 1: read the file and guess which column is which. */
export async function openList(form: FormData): Promise<Opened> {
  const r = await readStep(form);
  if ("problem" in r) return { ok: false, message: r.problem };
  const { header, rows } = r.sheet;
  return { ok: true, header, sample: rows.slice(0, 3).map((x) => x.cells), rows: rows.length, mapping: guessMapping(r.step.kind, header) };
}

const inputOf = (r: { step: Step; fileName: string; sheet: ReturnType<typeof readSheet> }): Input => ({
  fileName: r.fileName, rows: r.sheet.rows, mapping: r.step.mapping ?? {}, options: r.step.options ?? { answers: {}, byName: false, dates: null },
});

/** Step 2: what would happen. Changes nothing. */
export async function checkList(form: FormData): Promise<{ ok: false; message: string } | { ok: true; preview: Preview }> {
  const r = await readStep(form);
  if ("problem" in r) return { ok: false, message: r.problem };
  return { ok: true, preview: await PREVIEW[r.step.kind as Kind](r.user, inputOf(r)) };
}

/** Step 3: do it, if it's still exactly what was shown. */
export async function bringIn(form: FormData): Promise<Result> {
  const r = await readStep(form);
  if ("problem" in r) return { ok: false, message: r.problem };
  const result = await APPLY[r.step.kind as Kind](r.user, inputOf(r), r.step.fingerprint ?? "");
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

// ---------------------------------------------------------------- Devices by hand, and the "to fix" list

async function run<T>(schema: z.ZodType<T>, input: T, act: (user: CurrentUser, value: T) => Promise<Result>): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT };
  const p = schema.safeParse(input);
  if (!p.success) return { ok: false, message: "Some fields couldn't be read. Refresh and try again." };
  const result = await act(user, p.data);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

const id = z.string().min(1).max(64);
const ids = z.array(id).min(1).max(10_000);
const Device = z.object({
  id: id.nullable(), serial: z.string().max(200), model: z.string().max(200), type: z.enum(DEVICE_TYPES), ownerId: id.nullable(),
  purchased: z.iso.date().nullable(), warranty: z.iso.date().nullable(),
});
const Managers = z.object({ itemIds: ids, managerId: id });
const Owners = z.object({ itemIds: ids, ownerId: id });

export const saveOneDevice = async (input: z.infer<typeof Device>) => run(Device, input, saveDevice);
export const removeOneDevice = async (deviceId: string) => run(id, deviceId, removeDevice);
export const chooseManagers = async (input: z.infer<typeof Managers>) => run(Managers, input, fixManagers);
export const chooseOwners = async (input: z.infer<typeof Owners>) => run(Owners, input, fixOwners);
export const dismissItems = async (itemIds: string[]) => run(ids, itemIds, dismissFixes);
