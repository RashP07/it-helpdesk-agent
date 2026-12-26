// Seeds two fictional companies: "Acme Corp" (100 people, @acme.test) and, from seed-globex.ts, a small
// second one that shows and tests that companies are kept apart.
// Deterministic: the same data every run, so demos and evals are repeatable.
// Run with: pnpm db:seed                (it wipes and refills both demo companies)
//           npx tsx prisma/seed.ts --globex-only  (only refills Globex; Acme is left as it is)

import "dotenv/config"; // first: the database client reads DATABASE_URL as soon as it loads
import { fakerEN_GB, fakerEN_IN, fakerEN_US, type Faker } from "@faker-js/faker";
import { allCompaniesDb, dbFor } from "../src/lib/db";
import { loadRules, timesFor } from "../src/lib/ticket-clock";
import { seedGlobex, wipe } from "./seed-globex";

const db = dbFor("acme");

const SEED = 42;
for (const f of [fakerEN_IN, fakerEN_GB, fakerEN_US]) f.seed(SEED);
const f = fakerEN_IN; // for non-name randomness
const REF = new Date("2026-12-15T09:00:00Z"); // fixed "today" for generated dates

// ---------------------------------------------------------------- Departments

const DEPARTMENTS = [
  { id: "ENG", name: "Engineering", size: 40 },
  { id: "SALES", name: "Sales", size: 25 },
  { id: "MKT", name: "Marketing", size: 15 },
  { id: "HR", name: "Human Resources", size: 8 },
  { id: "IT", name: "IT", size: 12 },
] as const;
type DeptId = (typeof DEPARTMENTS)[number]["id"];

const TITLES: Record<DeptId, { head: string; lead?: string; staff: string[] }> = {
  ENG: { head: "Head of Engineering", lead: "Engineering Team Lead", staff: ["Software Engineer", "Senior Developer", "QA Engineer", "DevOps Engineer", "Frontend Developer"] },
  SALES: { head: "Sales Manager", staff: ["Account Executive", "Sales Development Rep", "Customer Success Manager"] },
  MKT: { head: "Marketing Manager", staff: ["Content Marketer", "Product Designer", "Growth Marketer"] },
  HR: { head: "HR Manager", staff: ["HR Business Partner", "Recruiter", "People Operations Specialist"] },
  IT: { head: "IT Administrator", staff: ["IT Support Specialist", "Systems Administrator", "Network Engineer"] },
};

// ---------------------------------------------------------------- Apps and policies

const APPS = [
  { id: "slack", name: "Slack", description: "Team chat", risk: "LOW", allStaff: true, depts: [] },
  { id: "zoom", name: "Zoom", description: "Video meetings", risk: "LOW", allStaff: true, depts: [] },
  { id: "notion", name: "Notion", description: "Company wiki and docs", risk: "LOW", allStaff: true, depts: [] },
  { id: "jira", name: "Jira", description: "Issue tracking", risk: "LOW", allStaff: false, depts: ["ENG", "IT"] },
  { id: "github", name: "GitHub", description: "Source code", risk: "MEDIUM", allStaff: false, depts: ["ENG", "IT"] },
  { id: "figma", name: "Figma", description: "Design and presentations", risk: "MEDIUM", allStaff: false, depts: ["ENG", "MKT", "SALES"] },
  { id: "salesforce", name: "Salesforce", description: "CRM for the sales team", risk: "MEDIUM", allStaff: false, depts: ["SALES"] },
  { id: "hubspot", name: "HubSpot", description: "Marketing automation", risk: "MEDIUM", allStaff: false, depts: ["MKT", "SALES"] },
  { id: "aws-production", name: "AWS Production", description: "Production cloud console", risk: "HIGH", allStaff: false, depts: ["ENG"] },
  { id: "workday-admin", name: "Workday Admin", description: "HR system administration", risk: "HIGH", allStaff: false, depts: ["HR"] },
] as const;

/** Programs IT installs on the laptop. The others open in the browser. */
const INSTALLED = new Set<string>(["slack", "zoom", "figma"]);

/** Apps everyone in a department already has. */
const DEFAULT_GRANTS: Record<DeptId, string[]> = {
  ENG: ["jira", "github"],
  SALES: ["salesforce"],
  MKT: ["hubspot", "figma"],
  HR: [],
  IT: ["jira", "github"],
};

// ---------------------------------------------------------------- Demo users (fixed, used in the "Log in as…" switcher)

const DEMO = {
  rahul: { name: "Rahul Verma", email: "rahul.verma@acme.test", dept: "SALES", title: "Sales Manager", role: "MANAGER" },
  priya: { name: "Priya Sharma", email: "priya.sharma@acme.test", dept: "SALES", title: "Account Executive", role: "EMPLOYEE" },
  kavya: { name: "Kavya Nair", email: "kavya.nair@acme.test", dept: "ENG", title: "Engineering Team Lead", role: "MANAGER" },
  arjun: { name: "Arjun Mehta", email: "arjun.mehta@acme.test", dept: "ENG", title: "Senior Developer", role: "EMPLOYEE" },
  meera: { name: "Meera Iyer", email: "meera.iyer@acme.test", dept: "IT", title: "IT Administrator", role: "IT_ADMIN" },
} as const;

// ---------------------------------------------------------------- Helpers

type Loc = "BANGALORE" | "LONDON" | "NEW_YORK";
const fakerFor: Record<Loc, Faker> = { BANGALORE: fakerEN_IN, LONDON: fakerEN_GB, NEW_YORK: fakerEN_US };

function pickLocation(): Loc {
  return f.helpers.weightedArrayElement([
    { weight: 60, value: "BANGALORE" as const },
    { weight: 25, value: "LONDON" as const },
    { weight: 15, value: "NEW_YORK" as const },
  ]);
}

const usedEmails = new Set<string>(Object.values(DEMO).map((d) => d.email));
function personFor(loc: Loc) {
  const fk = fakerFor[loc];
  for (;;) {
    const first = fk.person.firstName();
    const last = fk.person.lastName();
    const email = `${first}.${last}@acme.test`.toLowerCase().replace(/[^a-z.@]/g, "");
    if (!usedEmails.has(email)) {
      usedEmails.add(email);
      return { name: `${first} ${last}`, email };
    }
  }
}

const addYears = (d: Date, y: number) => new Date(d.getFullYear() + y, d.getMonth(), d.getDate());

// ---------------------------------------------------------------- Main

async function main() {
  if (process.argv.includes("--globex-only")) return seedGlobex();

  // Only the two demo companies: one you made yourself on the sign-up page is left alone.
  // Help articles stay: they cost money to import.
  await allCompaniesDb.organization.upsert({ where: { id: "acme" }, create: { id: "acme", name: "Acme Corp" }, update: { name: "Acme Corp" } });
  await wipe("acme");
  await seedAcme();
  await seedGlobex();
}

async function seedAcme() {
  await db.office.createMany({ data: [{ id: "BANGALORE", name: "Bangalore" }, { id: "LONDON", name: "London" }, { id: "NEW_YORK", name: "New York" }] });
  await db.department.createMany({ data: DEPARTMENTS.map(({ id, name }) => ({ id, name })) });

  // Apps and their department policies.
  for (const a of APPS) {
    await db.app.create({
      data: {
        id: a.id, name: a.name, description: a.description, risk: a.risk, allStaff: a.allStaff, needsInstall: INSTALLED.has(a.id),
      },
    });
    await db.appDepartment.createMany({ data: a.depts.map((departmentId) => ({ appId: a.id, departmentId })) });
  }

  // Employees: per department a head, (Engineering) team leads, then staff.
  type Row = { id: string; email: string; name: string; title: string; role: string; location: Loc; departmentId: DeptId; managerId: string | null };
  const rows: Row[] = [];
  let n = 0;
  const newId = () => `emp_${String(++n).padStart(3, "0")}`;
  const ids: Partial<Record<keyof typeof DEMO, string>> = {};

  for (const dept of DEPARTMENTS) {
    const t = TITLES[dept.id];
    // Head of department.
    const headDemo = dept.id === "SALES" ? DEMO.rahul : dept.id === "IT" ? DEMO.meera : null;
    const headLoc: Loc = "BANGALORE";
    const head = headDemo ?? { ...personFor(headLoc), title: t.head };
    const headRow: Row = {
      id: newId(), email: head.email, name: head.name, title: head.title,
      role: dept.id === "IT" ? "IT_ADMIN" : "MANAGER", location: headLoc, departmentId: dept.id, managerId: null,
    };
    rows.push(headRow);
    if (headDemo === DEMO.rahul) ids.rahul = headRow.id;
    if (headDemo === DEMO.meera) ids.meera = headRow.id;

    // Engineering team leads (Kavya is one of them).
    const leads: Row[] = [];
    if (dept.id === "ENG") {
      for (let i = 0; i < 3; i++) {
        const loc: Loc = i === 0 ? "BANGALORE" : pickLocation();
        const p = i === 0 ? DEMO.kavya : { ...personFor(loc), title: t.lead! };
        const r: Row = { id: newId(), email: p.email, name: p.name, title: p.title, role: "MANAGER", location: loc, departmentId: "ENG", managerId: headRow.id };
        rows.push(r);
        leads.push(r);
        if (i === 0) ids.kavya = r.id;
      }
    }

    // Staff.
    const staffCount = dept.size - 1 - leads.length;
    for (let i = 0; i < staffCount; i++) {
      let demo: (typeof DEMO)[keyof typeof DEMO] | null = null;
      if (dept.id === "SALES" && i === 0) demo = DEMO.priya;
      if (dept.id === "ENG" && i === 0) demo = DEMO.arjun;
      const loc: Loc = demo ? "BANGALORE" : pickLocation();
      const p = demo ?? { ...personFor(loc), title: f.helpers.arrayElement(t.staff) };
      // IT: the first three staff are also IT admins.
      const role = dept.id === "IT" && i < 3 ? "IT_ADMIN" : "EMPLOYEE";
      // Engineering staff report to a team lead (Arjun to Kavya); others to the head.
      const managerId = leads.length ? (demo === DEMO.arjun ? leads[0].id : leads[i % leads.length].id) : headRow.id;
      const r: Row = { id: newId(), email: p.email, name: p.name, title: p.title, role, location: loc, departmentId: dept.id, managerId };
      rows.push(r);
      if (demo === DEMO.priya) ids.priya = r.id;
      if (demo === DEMO.arjun) ids.arjun = r.id;
    }
  }

  // Insert managers first (no managerId), then set managers.
  await db.employee.createMany({ data: rows.map((r) => ({ ...r, managerId: null, orgAdmin: r.id === ids.meera })) });
  for (const r of rows.filter((r) => r.managerId)) {
    await db.employee.update({ where: { id: r.id }, data: { managerId: r.managerId } });
  }

  // Grants: everyone gets the all-staff apps, plus their department's defaults.
  const grants: { employeeId: string; appId: string; source: string }[] = [];
  for (const r of rows) {
    const apps = new Set<string>([...APPS.filter((a) => a.allStaff).map((a) => a.id), ...DEFAULT_GRANTS[r.departmentId]]);
    if (r.departmentId === "ENG" && r.role === "MANAGER") apps.add("aws-production"); // leads + head
    if (r.departmentId === "HR" && r.role === "MANAGER") apps.add("workday-admin");
    for (const appId of apps) grants.push({ employeeId: r.id, appId, source: "SEED" });
  }
  await db.grant.createMany({ data: grants });

  // Devices: one laptop each, monitors for some. Warranty = 3 years.
  const LAPTOPS = ["Dell Latitude 7450", "Lenovo ThinkPad T14", "MacBook Pro 14\"", "HP EliteBook 840"];
  const devices: { serial: string; model: string; type: string; purchasedAt: Date; warrantyEndsAt: Date; ownerId: string }[] = [];
  let serial = 1000;
  for (const r of rows) {
    // Demo: Arjun's laptop is out of warranty, Priya's is new.
    const purchasedAt =
      r.id === ids.arjun ? new Date("2023-03-10") :
      r.id === ids.priya ? new Date("2026-08-20") :
      f.date.between({ from: addYears(REF, -4), to: addYears(REF, 0) });
    devices.push({ serial: `ACME-LT-${++serial}`, model: f.helpers.arrayElement(LAPTOPS), type: "LAPTOP", purchasedAt, warrantyEndsAt: addYears(purchasedAt, 3), ownerId: r.id });
    if (f.number.int({ min: 1, max: 10 }) <= 3) {
      const p = f.date.between({ from: addYears(REF, -3), to: REF });
      devices.push({ serial: `ACME-MN-${++serial}`, model: "Dell UltraSharp 27", type: "MONITOR", purchasedAt: p, warrantyEndsAt: addYears(p, 3), ownerId: r.id });
    }
  }
  await db.device.createMany({ data: devices });

  // Tickets: a history of 20, assigned to IT staff. Priya has one open VPN ticket.
  const itStaff = rows.filter((r) => r.departmentId === "IT");
  const SAMPLE = [
    { title: "VPN keeps disconnecting", category: "NETWORK" },
    { title: "Laptop running very slow", category: "HARDWARE" },
    { title: "Cannot log in to Notion", category: "ACCOUNT" },
    { title: "Need Zoom webinar licence", category: "SOFTWARE" },
    { title: "Monitor flickering", category: "HARDWARE" },
    { title: "Wi-Fi drops in meeting room 4B", category: "NETWORK" },
    { title: "Outlook not syncing", category: "SOFTWARE" },
    { title: "Locked out after password change", category: "ACCOUNT" },
  ] as const;
  const rules = await loadRules(db);
  const tickets = [];
  for (let i = 0; i < 20; i++) {
    const isPriya = i === 0;
    const s = isPriya ? SAMPLE[0] : f.helpers.arrayElement(SAMPLE);
    const requester = isPriya ? rows.find((r) => r.id === ids.priya)! : f.helpers.arrayElement(rows);
    const createdAt = f.date.between({ from: addYears(REF, -1), to: REF });
    const status = isPriya ? "OPEN" : f.helpers.weightedArrayElement([
      { weight: 6, value: "CLOSED" }, { weight: 2, value: "RESOLVED" }, { weight: 1, value: "IN_PROGRESS" }, { weight: 1, value: "OPEN" },
    ]);
    const priority = f.helpers.arrayElement(["LOW", "MEDIUM", "MEDIUM", "HIGH"]);
    const done = status === "RESOLVED" || status === "CLOSED";
    tickets.push({
      // Finished ones had a time limit, so the late report has something to show. The app starts the clock of the open ones.
      ...(done ? { clockFrom: createdAt, ...timesFor(rules, { priority, clockFrom: createdAt }) } : {}),
      number: 1001 + i,
      title: s.title,
      description: isPriya ? "VPN disconnects every 10–15 minutes when working from home." : `${s.title}. Reported by the employee.`,
      category: s.category,
      priority,
      status,
      requesterId: requester.id,
      assigneeId: f.helpers.arrayElement(itStaff).id,
      createdAt,
      resolvedAt: done ? new Date(createdAt.getTime() + 2 * 864e5) : null,
    });
  }
  await db.ticket.createMany({ data: tickets });

  // Approvals: two pending for Rahul (so the inbox has something to show), one decided.
  const salesStaff = rows.filter((r) => r.departmentId === "SALES" && r.role === "EMPLOYEE" && r.id !== ids.priya);
  await db.approval.createMany({
    data: [
      { requesterId: salesStaff[0].id, approverId: ids.rahul!, appId: "figma", reason: "Customer pitch deck", status: "PENDING" },
      { requesterId: salesStaff[1].id, approverId: ids.rahul!, appId: "hubspot", reason: "Track campaign leads", status: "PENDING" },
      { requesterId: salesStaff[2].id, approverId: ids.rahul!, appId: "figma", reason: "Proposal designs", status: "APPROVED", decidedById: ids.rahul!, decidedAt: new Date("2026-12-10T10:00:00Z") },
    ],
  });
  await db.grant.create({ data: { employeeId: salesStaff[2].id, appId: "figma", source: "APPROVAL:seed" } });

  // A ticket for something new, waiting for Rahul before IT sees it.
  await db.ticket.create({
    data: {
      number: 1021, title: "Zoom webinar licence", description: "A licence to host webinars for up to 500 people.\nReason: Monthly product demo for customers",
      category: "SOFTWARE", priority: "LOW", status: "AWAITING_APPROVAL", requesterId: salesStaff[3].id, approverId: ids.rahul!,
    },
  });

  // Summary.
  const counts = {
    departments: await db.department.count(),
    employees: await db.employee.count(),
    apps: await db.app.count(),
    policies: await db.appDepartment.count(),
    grants: await db.grant.count(),
    devices: await db.device.count(),
    tickets: await db.ticket.count(),
    approvals: await db.approval.count(),
  };
  console.log("Seeded Acme Corp:", counts);
  console.log("Demo users:", Object.values(DEMO).map((d) => `${d.name} <${d.email}>`).join(", "));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => allCompaniesDb.$disconnect());
