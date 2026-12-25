import { dbFor } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";

/** Who approves this person's requests: their manager, or an IT admin of their own company if they have none. */
export async function findApprover(user: CurrentUser) {
  if (user.manager) return user.manager;
  return dbFor(user.org.id).employee.findFirst({
    where: { role: "IT_ADMIN", active: true, id: { not: user.id } },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
}

/** Finds one of the company's apps by id ("figma") or name ("Figma", "aws production"). */
export async function findApp(user: CurrentUser, query: string) {
  const q = query.trim().toLowerCase();
  const apps = await dbFor(user.org.id).app.findMany({ include: { departments: true } });
  return apps.find((a) => a.id === q || a.name.toLowerCase() === q) ?? apps.find((a) => a.name.toLowerCase().includes(q)) ?? null;
}
