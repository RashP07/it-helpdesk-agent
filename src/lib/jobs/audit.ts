// Once a day: were audit records changed or removed? Tells the admins, once for each new problem.

import { auditProblems, checkAudit, lastCheck } from "@/lib/audit";
import type { CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";

export async function watchAudit(org: CurrentUser["org"], now = new Date()) {
  const before = await lastCheck(org.id);
  const problems = auditProblems(await checkAudit(org.id, now));
  if (!problems.length || problems.join() === (before ? auditProblems(before.check).join() : "")) return;
  const db = dbFor(org.id);
  const admins = await db.employee.findMany({ where: { active: true, OR: [{ role: "IT_ADMIN" }, { orgAdmin: true }] }, select: { id: true } });
  await db.notification.createMany({ data: admins.map((a) => ({ employeeId: a.id, text: `Please look at the audit log. ${problems.join(" ")}` })) });
}
