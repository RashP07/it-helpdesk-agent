// Prints a quick summary of the seeded company, to check the data looks right.
// Run with: pnpm db:check

import "dotenv/config"; // first: the database client reads DATABASE_URL as soon as it loads
import { allCompaniesDb, dbFor } from "../src/lib/db";

const db = dbFor("acme");

async function main() {
  console.log("\n== Companies");
  for (const o of await allCompaniesDb.organization.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { employees: true, tickets: true, docChunks: true } } } })) {
    console.log(`  ${o.name.padEnd(12)} ${o._count.employees} people, ${o._count.tickets} tickets, ${o._count.docChunks} help sections`);
  }
  console.log("\nThe rest is Acme Corp.");
  console.log("\n== Employees by department and role");
  const depts = await db.department.findMany({ include: { employees: { select: { role: true } } }, orderBy: { id: "asc" } });
  for (const d of depts) {
    const byRole = d.employees.reduce<Record<string, number>>((m, e) => ((m[e.role] = (m[e.role] ?? 0) + 1), m), {});
    console.log(`  ${d.name.padEnd(16)} ${String(d.employees.length).padStart(3)}  ${JSON.stringify(byRole)}`);
  }

  console.log("\n== Employees by location");
  const locs = await db.employee.groupBy({ by: ["location"], _count: true });
  for (const l of locs) console.log(`  ${l.location.padEnd(10)} ${l._count}`);

  console.log("\n== Demo users");
  const emails = ["priya.sharma@acme.test", "rahul.verma@acme.test", "arjun.mehta@acme.test", "kavya.nair@acme.test", "meera.iyer@acme.test"];
  for (const email of emails) {
    const e = await db.employee.findFirstOrThrow({
      where: { email },
      include: {
        department: true, manager: true, grants: { select: { appId: true } },
        devices: { where: { type: "LAPTOP" } }, _count: { select: { reports: true } },
      },
    });
    const laptop = e.devices[0];
    const warranty = !laptop.warrantyEndsAt ? "not known" : laptop.warrantyEndsAt > new Date() ? "in warranty" : "OUT OF WARRANTY";
    console.log(`  ${e.name} — ${e.title} (${e.role}), ${e.department.name}, ${e.location}`);
    console.log(`     manager: ${e.manager?.name ?? "—"} · direct reports: ${e._count.reports}`);
    console.log(`     apps: ${e.grants.map((g) => g.appId).sort().join(", ")}`);
    console.log(`     laptop: ${laptop.model} ${laptop.serial}, warranty to ${laptop.warrantyEndsAt?.toISOString().slice(0, 10) ?? "?"} (${warranty})`);
  }

  console.log("\n== Access policies");
  const apps = await db.app.findMany({ include: { departments: true }, orderBy: { risk: "asc" } });
  for (const a of apps) {
    const who = a.allStaff ? "everyone" : a.departments.map((d) => d.departmentId).join(", ");
    console.log(`  ${a.name.padEnd(15)} ${a.risk.padEnd(7)} ${who}`);
  }

  console.log("\n== Approvals");
  const approvals = await db.approval.findMany({ include: { requester: true, approver: true, app: true } });
  for (const a of approvals) console.log(`  ${a.status.padEnd(9)} ${a.requester.name} → ${a.app.name} (approver: ${a.approver.name})`);

  console.log("\n== Tickets by status");
  const t = await db.ticket.groupBy({ by: ["status"], _count: true });
  console.log("  " + t.map((x) => `${x.status}: ${x._count}`).join(" · "));
}

main().finally(() => allCompaniesDb.$disconnect());
