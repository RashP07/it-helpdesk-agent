import { db } from "@/lib/db";
import type { Role } from "@/lib/domain";

/** What the app knows about a signed-in person. Never taken from the chat: only from the session. */
export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  title: string;
  role: Role;
  location: string;
  department: { id: string; name: string };
  manager: { id: string; name: string } | null;
};

/** Loads an active employee by id or email. Leavers (active = false) return null. */
export async function loadUser(where: { id: string } | { email: string }): Promise<CurrentUser | null> {
  const e = await db.employee.findUnique({
    where,
    include: { department: true, manager: { select: { id: true, name: true } } },
  });
  if (!e || !e.active) return null;
  return {
    id: e.id,
    name: e.name,
    email: e.email,
    title: e.title,
    role: e.role as Role,
    location: e.location,
    department: { id: e.department.id, name: e.department.name },
    manager: e.manager,
  };
}
