// Choices for the People forms, read on the server and passed to the client forms. People aren't in here:
// the forms search for them (person-picker.tsx), because a company can have thousands.
import type { CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";

export async function formOptions(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const [departments, offices] = await Promise.all([
    db.department.findMany({ orderBy: { name: "asc" } }),
    db.office.findMany({ orderBy: { name: "asc" } }),
  ]);
  return {
    departments: departments.map((d) => ({ value: d.id, label: d.name })),
    offices: offices.map((o) => ({ value: o.id, label: o.name })),
  };
}
export type FormOptions = Awaited<ReturnType<typeof formOptions>>;
