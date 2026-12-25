"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dbFor } from "@/lib/db";
import { createInvite, resetSignIn } from "@/lib/auth/accounts";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ROLES } from "@/lib/domain";
import { applyJoin, applyLeave, applyMove, planJoin, planLeave, planMove, type JmlResult } from "@/lib/jml";

// Who is acting always comes from the session. The JML rules check again that they're an IT admin.

const id = z.string().min(1).max(64);
const Join = z.object({
  name: z.string().max(100), email: z.string().max(200), title: z.string().max(100),
  role: z.enum(ROLES), departmentId: z.string().max(20), managerId: id.nullable(), location: z.string().max(40),
});
const Move = z.object({
  employeeId: id, title: z.string().max(100), role: z.enum(ROLES), departmentId: z.string().max(20), location: z.string().max(40),
  managerId: id.nullable(), newReportIds: z.array(id).max(60).optional(),
});
const Leave = z.object({ employeeId: id });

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
