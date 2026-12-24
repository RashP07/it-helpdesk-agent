import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { canOpenPage, type PageId } from "@/lib/permissions";
import { loadUser, type CurrentUser } from "./load-user";
import { readSession } from "./session";

export type { CurrentUser };

/** The signed-in employee, or null. Read once per request. A leaver is signed out on their next request. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const { employeeId } = await readSession();
  if (!employeeId) return null;
  return loadUser({ id: employeeId });
});

/** For pages and server actions: signed-in user, or go to the login page. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Signed-in user plus whether their role may open this page. */
export async function requirePage(page: PageId) {
  const user = await requireUser();
  return { user, allowed: canOpenPage(user.role, page) };
}
