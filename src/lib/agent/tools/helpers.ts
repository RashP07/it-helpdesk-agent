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

/** Text someone else typed, before the model reads it: one line, no hidden characters, not too long. */
export function quote(text: string, max = 300) {
  const clean = text.replace(/\p{Cf}/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s_-]+/g, " ").trim();

/**
 * Finds one of the company's apps by its full name or id ("Figma", "aws production", "aws-production").
 * Part of a name never picks an app, because a low-risk one is granted at once: it only suggests.
 */
export async function findApp(user: CurrentUser, query: string) {
  const q = plain(query);
  const apps = await dbFor(user.org.id).app.findMany({ include: { departments: true } });
  const same = apps.filter((a) => plain(a.name) === q || plain(a.id) === q);
  if (same.length === 1) return { app: same[0], similar: [] };
  const similar = same.length ? same : q.length < 2 ? [] : apps.filter((a) => plain(a.name).includes(q) || q.includes(plain(a.name)));
  return { app: null, similar: similar.map((a) => a.name) };
}
