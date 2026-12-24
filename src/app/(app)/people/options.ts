// Choices for the People forms, read on the server and passed to the client forms.
import { db } from "@/lib/db";

export async function formOptions() {
  const [departments, people] = await Promise.all([
    db.department.findMany({ orderBy: { name: "asc" } }),
    db.employee.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, title: true, role: true, departmentId: true, managerId: true },
    }),
  ]);
  return {
    departments: departments.map((d) => ({ id: d.id, name: d.name })),
    people,
  };
}
export type FormOptions = Awaited<ReturnType<typeof formOptions>>;
