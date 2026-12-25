"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { allCompaniesDb } from "@/lib/db";
import { isDemoUser } from "./demo-users";
import { clearSession, writeSession } from "./session";

const LoginInput = z.object({ employeeId: z.string().min(1) });

/**
 * Demo sign-in: pick one of the demo employees. No passwords in the MVP.
 * Later this is replaced by company SSO (e.g. Microsoft Entra ID); the rest of the app
 * only ever sees the session, so nothing else changes.
 */
export async function signInAs(formData: FormData) {
  const parsed = LoginInput.safeParse({ employeeId: formData.get("employeeId") });
  if (!parsed.success) redirect("/login?error=invalid");

  const employee = await allCompaniesDb.employee.findUnique({ where: { id: parsed.data.employeeId } });
  if (!employee || !employee.active || !isDemoUser(employee)) redirect("/login?error=invalid");

  await writeSession({ employeeId: employee.id });
  redirect("/chat");
}

export async function signOut() {
  await clearSession();
  redirect("/login");
}
