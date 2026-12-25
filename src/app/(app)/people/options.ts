// Choices for the People forms, read on the server and passed to the client forms.
import type { CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";

export async function formOptions(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const [departments, offices, people] = await Promise.all([
    db.department.findMany({ orderBy: { name: "asc" } }),
    db.office.findMany({ orderBy: { name: "asc" } }),
    db.employee.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, title: true, role: true, departmentId: true, managerId: true },
    }),
  ]);
  return {
    departments: departments.map((d) => ({ id: d.id, name: d.name })),
    offices: offices.map((o) => ({ value: o.id, label: o.name })),
    people,
  };
}
export type FormOptions = Awaited<ReturnType<typeof formOptions>>;
