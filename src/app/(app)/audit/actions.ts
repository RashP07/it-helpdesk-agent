"use server";

import { revalidatePath } from "next/cache";
import { auditProblems, checkAudit } from "@/lib/audit";
import { getCurrentUser } from "@/lib/auth/current-user";
import type { Result } from "@/lib/change";
import { canOpenPage } from "@/lib/permissions";

export async function checkNow(): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session ended. Please sign in again." };
  if (!canOpenPage(user, "audit")) return { ok: false, message: "Only IT admins and company admins can do this." };
  const problems = auditProblems(await checkAudit(user.org.id));
  revalidatePath("/audit");
  return problems.length ? { ok: false, message: problems.join(" ") } : { ok: true, message: "Checked. Nothing was changed or removed." };
}
