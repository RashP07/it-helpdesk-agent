import { db } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";

/** Who approves this person's requests: their manager, or an IT admin if they have none. */
export async function findApprover(user: CurrentUser) {
  if (user.manager) return user.manager;
  return db.employee.findFirst({
    where: { role: "IT_ADMIN", active: true, id: { not: user.id } },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
}

/** Finds an app by id ("figma") or name ("Figma", "aws production"). */
export async function findApp(query: string) {
  const q = query.trim().toLowerCase();
  const apps = await db.app.findMany({ include: { departments: true } });
  return apps.find((a) => a.id === q || a.name.toLowerCase() === q) ?? apps.find((a) => a.name.toLowerCase().includes(q)) ?? null;
}
