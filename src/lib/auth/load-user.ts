import { allCompaniesDb } from "@/lib/db";
import type { Role } from "@/lib/domain";

/** What the app knows about a signed-in person. Never taken from the chat: only from the session. */
export type CurrentUser = {
  id: string;
  /** Their company. Every database call for this person goes through dbFor(org.id). */
  org: { id: string; name: string; /** Decides which day it is. */ timeZone?: string };
  name: string;
  email: string;
  title: string;
  role: Role;
  /** Runs the company's account: Settings, invites, and who else is a company admin. Not a kind of IT admin. */
  orgAdmin: boolean;
  location: string;
  department: { id: string; name: string };
  manager: { id: string; name: string } | null;
};

/**
 * Loads an active employee by id, or by email within a company (two companies can hold the same email).
 * Leavers (active = false) return null. Looks across companies: this is where we learn which one it is.
 */
export async function loadUser(where: { id: string } | { orgId: string; email: string }): Promise<CurrentUser | null> {
  const e = await allCompaniesDb.employee.findUnique({
    where: "id" in where ? { id: where.id } : { orgId_email: { orgId: where.orgId, email: where.email } },
    include: { org: { select: { id: true, name: true, setup: { select: { timeZone: true } } } }, department: true, manager: { select: { id: true, name: true } } },
  });
  if (!e || !e.active) return null;
  return {
    id: e.id,
    org: { id: e.org.id, name: e.org.name, timeZone: e.org.setup?.timeZone },
    name: e.name,
    email: e.email,
    title: e.title,
    role: e.role as Role,
    orgAdmin: e.orgAdmin,
    location: e.location,
    department: { id: e.department.id, name: e.department.name },
    manager: e.manager,
  };
}
