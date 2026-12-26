"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import type { CurrentUser } from "@/lib/auth/load-user";
import { RISK_LEVELS } from "@/lib/domain";
import * as settings from "@/lib/settings";
import type { Result } from "@/lib/settings";

// Who is acting always comes from the session. src/lib/settings.ts checks that they're a company admin.

const id = z.string().min(1).max(64);
const name = z.string().trim().min(2, "Enter a name of at least 2 letters.").max(40, "Use at most 40 characters.");
const App = z.object({
  id: id.nullable(), name, description: z.string().trim().min(2, "Say in a few words what it's for.").max(120),
  risk: z.enum(RISK_LEVELS), allStaff: z.boolean(), needsInstall: z.boolean(), departmentIds: z.array(id).max(100),
});

async function run<T>(schema: z.ZodType<T>, input: T, act: (user: CurrentUser, value: T) => Promise<Result>): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session ended. Please sign in again." };
  const p = schema.safeParse(input);
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const result = await act(user, p.data);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export const addOffice = async (input: string) => run(name, input, settings.addOffice);
export const removeOffice = async (input: string) => run(id, input, settings.removeOffice);
export const addDepartment = async (input: string) => run(name, input, settings.addDepartment);
export const removeDepartment = async (input: string) => run(id, input, settings.removeDepartment);
export const saveApp = async (input: z.infer<typeof App>) => run(App, input, settings.saveApp);
export const removeApp = async (input: string) => run(id, input, settings.removeApp);
export const setBackupApprover = async (input: string | null) => run(id.nullable(), input, settings.setBackupApprover);
export const setTimeZone = async (input: string) => run(z.string().min(1).max(60), input, settings.setTimeZone);
const zone = z.string().min(1).max(60);
const day = z.iso.date("Choose a date.");
const time = z.string().max(5);
const hours = z.number().nullable();
export const setOfficeTimeZone = async (officeId: string, timeZone: string | null) => run(z.object({ officeId: id, timeZone: zone.nullable() }), { officeId, timeZone }, settings.setOfficeTimeZone);
export const setWorkHours = async (input: { days: number[]; from: string; until: string }) => run(z.object({ days: z.array(z.number()).max(7), from: time, until: time }), input, settings.setWorkHours);
export const addHoliday = async (input: { name: string; from: string; until?: string }) => run(z.object({ name: z.string().max(60), from: day, until: day.optional() }), input, settings.addHoliday);
export const removeHoliday = async (input: string) => run(id, input, settings.removeHoliday);
export const setLimits = async (input: settings.LimitsInput) => run(z.object({ urgent: hours, high: hours, medium: hours, low: hours, allHours: z.boolean() }), input, settings.setLimits);
export const removeHrKey = async () => run(z.null(), null, settings.removeHrKey);
export async function makeHrKey(): Promise<Result & { key?: string }> {
  const user = await getCurrentUser();
  return user ? settings.makeHrKey(user) : { ok: false, message: "Your session ended. Please sign in again." };
}
export const setOrgAdmin = async (employeeId: string, on: boolean) =>
  run(z.object({ employeeId: id, on: z.boolean() }), { employeeId, on }, (user, v) => settings.setOrgAdmin(user, v.employeeId, v.on));
