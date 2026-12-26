"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbFor } from "@/lib/db";
import { createInvite, resetSignIn } from "@/lib/auth/accounts";
import { getCurrentUser } from "@/lib/auth/current-user";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { Result } from "@/lib/change";
import { clearStandIn, setStandIn } from "@/lib/cover";
import { ROLES } from "@/lib/domain";
import { inviteMany } from "@/lib/invite-many";
import { applyJoin, applyLastDay, applyLeave, applyMove, HERE_OR_COMING, planJoin, planLeave, planMove, type JmlResult } from "@/lib/jml";
import { editPerson, recordApp, removeAppAccess } from "@/lib/people";
import { APPROVER_ROLES, canOpenPage } from "@/lib/permissions";

// Who is acting always comes from the session. The JML rules check again that they're an IT admin.

const id = z.string().min(1).max(64);
const Join = z.object({
  name: z.string().max(100), email: z.string().max(200), title: z.string().max(100),
  role: z.enum(ROLES), departmentId: z.string().max(20), managerId: id.nullable(), location: z.string().max(40), rejoinId: id.optional(),
  startsOn: z.iso.date().nullable().optional(), endsOn: z.iso.date().nullable().optional(),
});
const Move = z.object({
  employeeId: id, title: z.string().max(100), role: z.enum(ROLES), departmentId: z.string().max(20), location: z.string().max(40),
  managerId: id.nullable(), newReportIds: z.array(id).max(200).optional(),
});
const Leave = z.object({ employeeId: id });
const LastDay = z.object({ employeeId: id, endsOn: z.iso.date().nullable() });

export type Preview = { errors: string[]; changes: string[] };
const BAD_INPUT: Preview = { errors: ["Some fields couldn't be read. Refresh and try again."], changes: [] };
const SIGNED_OUT = "Your session ended. Please sign in again.";

export async function previewJoin(input: z.infer<typeof Join>): Promise<Preview> {
  const user = await getCurrentUser();
  if (!user) return { errors: [SIGNED_OUT], changes: [] };
  const p = Join.safeParse(input);
  if (!p.success) return BAD_INPUT;
  const { errors, changes } = await planJoin(dbFor(user.org.id), user, p.data);
  return { errors, changes };
}

export async function previewMove(input: z.infer<typeof Move>): Promise<Preview> {
  const user = await getCurrentUser();
  if (!user) return { errors: [SIGNED_OUT], changes: [] };
  const p = Move.safeParse(input);
  if (!p.success) return BAD_INPUT;
  const { errors, changes } = await planMove(dbFor(user.org.id), user, p.data);
  return { errors, changes };
}

export async function previewLeave(input: z.infer<typeof Leave>): Promise<Preview> {
  const user = await getCurrentUser();
  if (!user) return { errors: [SIGNED_OUT], changes: [] };
  const p = Leave.safeParse(input);
  if (!p.success) return BAD_INPUT;
  const { errors, changes } = await planLeave(dbFor(user.org.id), user, p.data);
  return { errors, changes };
}

function done<T extends JmlResult>(result: T) {
  revalidatePath("/people", "layout");
  revalidatePath("/approvals");
  return result;
}

export async function joinEmployee(input: z.infer<typeof Join>): Promise<JmlResult & { employeeId?: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT, changes: [] };
  const p = Join.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0], changes: [] };
  return done(await applyJoin(user, p.data));
}

export async function moveEmployee(input: z.infer<typeof Move>): Promise<JmlResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT, changes: [] };
  const p = Move.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0], changes: [] };
  return done(await applyMove(user, p.data));
}

export async function offboardEmployee(input: z.infer<typeof Leave>): Promise<JmlResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT, changes: [] };
  const p = Leave.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0], changes: [] };
  return done(await applyLeave(user, p.data));
}

/** Sets or removes (null) someone's last day. */
export async function saveLastDay(input: z.infer<typeof LastDay>): Promise<JmlResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT, changes: [] };
  const p = LastDay.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0], changes: [] };
  const r = done(await applyLastDay(user, p.data));
  return r.ok ? { ...r, message: `${r.changes.join(". ")}.` } : r;
}

export async function invitePerson(input: z.infer<typeof Leave>): Promise<{ ok: boolean; message: string; token?: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT };
  const p = Leave.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0] };
  return createInvite(user, p.data.employeeId);
}

export async function resetPersonSignIn(input: z.infer<typeof Leave>): Promise<{ ok: boolean; message: string }> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT };
  const p = Leave.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0] };
  return resetSignIn(user, p.data.employeeId);
}

// ---------------------------------------------------------------- Searching for people

export type PersonOption = { value: string; label: string; meta?: string };
const Search = z.object({ q: z.string().max(100), approversOnly: z.boolean().optional(), coming: z.boolean().optional(), departmentId: z.string().max(40).optional(), exclude: z.array(id).max(200).optional() });
export type PersonSearch = z.infer<typeof Search>;

/** For the pickers: at most 20 people whose name or email fits. `coming` adds those who start later. Managers only ever get other approvers (to choose a stand-in). */
export async function searchPeople(input: PersonSearch): Promise<PersonOption[]> {
  const user = await getCurrentUser();
  const p = Search.safeParse(input);
  if (!user || !p.success) return [];
  const approversOnly = p.data.approversOnly || !canOpenPage(user, "people");
  if (!canOpenPage(user, "people") && !APPROVER_ROLES.includes(user.role)) return [];
  const q = p.data.q.trim();
  const people = await dbFor(user.org.id).employee.findMany({
    where: {
      AND: [p.data.coming ? HERE_OR_COMING : { active: true }, q ? { OR: [{ name: { contains: q } }, { email: { contains: q.toLowerCase() } }] } : {}],
      ...(approversOnly ? { role: { in: [...APPROVER_ROLES] } } : {}),
      ...(p.data.departmentId ? { departmentId: p.data.departmentId } : {}),
      ...(p.data.exclude?.length ? { id: { notIn: p.data.exclude } } : {}),
    },
    orderBy: [{ name: "asc" }, { email: "asc" }],
    take: 20,
    select: { id: true, name: true, title: true, department: { select: { name: true } } },
  });
  return people.map((e) => ({ value: e.id, label: e.name, meta: `${e.title}, ${e.department.name}` }));
}

// ---------------------------------------------------------------- Corrections, stand-ins and recorded apps

async function run<T>(schema: z.ZodType<T>, input: T, act: (user: CurrentUser, value: T) => Promise<Result>): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: SIGNED_OUT };
  const p = schema.safeParse(input);
  if (!p.success) return { ok: false, message: BAD_INPUT.errors[0] };
  const result = await act(user, p.data);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
const Edit = z.object({ employeeId: id, name: z.string().max(200), email: z.string().max(200), employeeNumber: z.string().max(100).nullable() });
const Cover = z.object({ employeeId: id, standInId: id, from: z.iso.date(), until: z.iso.date() });
const PersonApp = z.object({ employeeId: id, appId: id });

export const saveDetails = async (input: z.infer<typeof Edit>) => run(Edit, input, editPerson);
export const chooseStandIn = async (input: z.infer<typeof Cover>) => run(Cover, input, setStandIn);
export const removeStandIn = async (employeeId: string) => run(id, employeeId, clearStandIn);
export const recordPersonApp = async (input: z.infer<typeof PersonApp>) => run(PersonApp, input, recordApp);
const Many = z.object({ departmentId: z.string().max(40).nullable() });
export const invitePeople = async (input: z.infer<typeof Many>) => run(Many, input, inviteMany);
export const removePersonApp = async (input: z.infer<typeof PersonApp>) => run(PersonApp, input, removeAppAccess);
