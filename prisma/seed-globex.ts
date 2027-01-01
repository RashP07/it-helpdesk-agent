// The second company. Small, and made to clash with Acme on purpose: the same department and app ids, the
// same ticket numbers, someone with the same name, and different rules for the same app (Figma). If the
// wall between companies ever leaks, these are what shows it. Every text here says "Globex" or is unique
// to it, so a leak is easy to spot in a test or on screen.

import { allCompaniesDb, dbFor } from "../src/lib/db";

const ID = "globex";
const day = (s: string) => new Date(`${s}T09:00:00Z`);

/** Empties one company, in dependency order. Its help articles stay, and so does the company itself. */
export async function wipe(orgId: string) {
  const db = dbFor(orgId);
  await db.email.deleteMany();
  await db.job.deleteMany();
  await db.reminder.deleteMany();
  await db.holiday.deleteMany();
  await db.fixItem.deleteMany();
  await db.savedMatch.deleteMany();
  await db.companySetup.deleteMany();
  await db.article.updateMany({ data: { updatedById: null } });
  await db.notification.deleteMany();
  await db.feedback.deleteMany();
  await db.roleHistory.deleteMany();
  await db.fix.deleteMany();
  await db.message.deleteMany();
  await db.conversation.deleteMany();
  await db.auditLog.deleteMany();
  await db.auditHead.deleteMany();
  await db.aiUse.deleteMany();
  await db.ticket.deleteMany();
  await db.approval.deleteMany();
  await db.grant.deleteMany();
  await db.device.deleteMany();
  await db.appDepartment.deleteMany();
  await db.app.deleteMany();
  await db.account.deleteMany();
  await db.invite.deleteMany();
  await db.hrEvent.deleteMany();
  await db.hrKey.deleteMany();
  await db.employee.updateMany({ data: { managerId: null, standInId: null } });
  await db.employee.deleteMany();
  await db.department.deleteMany();
  await db.office.deleteMany();
}

const PEOPLE = [
  { id: "glx_001", name: "Nora Olsen", title: "Head of IT", role: "IT_ADMIN", departmentId: "IT", managerId: null },
  { id: "glx_002", name: "Sam Carter", title: "Systems Administrator", role: "IT_ADMIN", departmentId: "IT", managerId: "glx_001" },
  { id: "glx_003", name: "Elena Rossi", title: "Head of Sales", role: "MANAGER", departmentId: "SALES", managerId: null },
  { id: "glx_004", name: "Priya Sharma", title: "Sales Executive", role: "EMPLOYEE", departmentId: "SALES", managerId: "glx_003" },
  { id: "glx_005", name: "Owen Hughes", title: "Sales Executive", role: "EMPLOYEE", departmentId: "SALES", managerId: "glx_003" },
  { id: "glx_006", name: "Tomas Becker", title: "Engineering Manager", role: "MANAGER", departmentId: "ENG", managerId: null },
  { id: "glx_007", name: "Aiko Tanaka", title: "Software Engineer", role: "EMPLOYEE", departmentId: "ENG", managerId: "glx_006" },
  { id: "glx_008", name: "Lucas Meyer", title: "Software Engineer", role: "EMPLOYEE", departmentId: "ENG", managerId: "glx_006" },
] as const;

const APPS = [
  { id: "slack", name: "Slack", description: "Team chat", risk: "LOW", allStaff: true, needsInstall: true, depts: [] },
  // At Acme, Figma needs a manager. Here everyone gets it at once.
  { id: "figma", name: "Figma", description: "Design files", risk: "LOW", allStaff: true, needsInstall: true, depts: [] },
  { id: "salesforce", name: "Salesforce", description: "Globex customer records", risk: "MEDIUM", allStaff: false, needsInstall: false, depts: ["SALES"] },
  { id: "aws-production", name: "AWS Production", description: "Globex production cloud", risk: "HIGH", allStaff: false, needsInstall: false, depts: ["ENG"] },
  { id: "globex-vault", name: "Globex Vault", description: "Globex contract archive", risk: "MEDIUM", allStaff: false, needsInstall: false, depts: ["SALES"] },
];

export async function seedGlobex() {
  await allCompaniesDb.organization.upsert({ where: { id: ID }, create: { id: ID, name: "Globex Ltd" }, update: { name: "Globex Ltd" } });
  await wipe(ID);
  const db = dbFor(ID);

  await db.office.createMany({ data: [{ id: "LONDON", name: "London" }, { id: "GLX_OSLO", name: "Oslo" }] });
  await db.department.createMany({ data: [{ id: "ENG", name: "Engineering" }, { id: "SALES", name: "Sales" }, { id: "IT", name: "IT" }] });
  for (const { depts, ...app } of APPS) {
    await db.app.create({ data: app });
    await db.appDepartment.createMany({ data: depts.map((departmentId) => ({ appId: app.id, departmentId })) });
  }

  const email = (name: string) => `${name.toLowerCase().replace(" ", ".")}@globex.test`;
  await db.employee.createMany({ data: PEOPLE.map((p) => ({ ...p, managerId: null, email: email(p.name), location: "LONDON" })) });
  for (const p of PEOPLE) if (p.managerId) await db.employee.update({ where: { id: p.id }, data: { managerId: p.managerId } });

  // Nora runs Globex's account. She signs in with her work email; Sam has an invite nobody can use (its link was never kept).
  await db.employee.update({ where: { id: "glx_001" }, data: { orgAdmin: true } });
  await db.account.create({ data: { employeeId: "glx_001", issuer: "email", subject: "glx_001", email: "nora.olsen@globex.test" } });
  await db.invite.create({ data: { employeeId: "glx_002", tokenHash: "seeded-no-link", createdById: "glx_001", expiresAt: day("2027-12-31") } });

  // An HR connection nobody can use (its key was never kept), and one event it sent.
  await db.hrKey.create({ data: { keyHash: "seeded-no-key", createdById: "glx_001" } });
  await db.hrEvent.create({ data: { eventId: "globex-hr-1", bodyHash: "seeded", event: "employee.joined", email: "priya.sharma@globex.test", status: "DONE", createdAt: day("2026-12-01") } });

  await db.grant.createMany({ data: PEOPLE.map((p) => ({ employeeId: p.id, appId: "slack", source: "SEED" })) });
  await db.grant.createMany({ data: ["glx_003", "glx_004"].map((employeeId) => ({ employeeId, appId: "salesforce", source: "SEED" })) });
  await db.device.createMany({
    data: PEOPLE.map((p, i) => ({ serial: `GLX-LT-${2001 + i}`, model: "Framework Laptop 13", type: "LAPTOP", purchasedAt: day("2025-06-01"), warrantyEndsAt: day("2028-06-01"), ownerId: p.id })),
  });

  // Company setup: a backup approver, one remembered name, one thing to fix, one article as written.
  await db.companySetup.create({ data: { backupApproverId: "glx_002" } });
  await db.savedMatch.create({ data: { kind: "DEPARTMENT", text: "globex engg", targetId: "ENG" } });
  await db.fixItem.create({ data: { upload: "DEVICES", kind: "ROW", line: 7, about: "GLX-LT-2099", written: "GLX-LT-2099", problem: "This Globex row has no model.", createdAt: day("2026-12-05") } });
  await db.article.deleteMany({ where: { slug: "globex-seeded" } });
  await db.article.create({ data: { slug: "globex-seeded", title: "Globex visitor passes", body: "Ask the Globex front desk for a visitor pass.", roles: "all", updatedById: "glx_001" } });

  // One email, one job that ran, one reminder.
  await db.email.create({ data: { employeeId: "glx_003", kind: "WAITING_REQUESTS", subject: "1 request is waiting for your decision", body: "Hello Elena, a Globex Vault request is waiting.", status: "TEST", sentTo: "elena.rossi@globex.test", sentAt: day("2026-12-16"), createdAt: day("2026-12-16") } });
  await db.job.create({ data: { name: "GLOBEX_SEEDED", nextRunAt: day("2027-12-31"), lastRunAt: day("2026-12-16") } });
  await db.reminder.create({ data: { key: "globex-seeded", lastAt: day("2026-12-16") } });
  await db.holiday.create({ data: { day: day("2026-12-26"), name: "Globex Boxing Day" } });

  // The same numbers as Acme's first tickets.
  await db.ticket.createMany({
    data: [
      { number: 1001, title: "Globex badge printer offline", description: "The badge printer at the Globex front desk is offline.", category: "HARDWARE", priority: "URGENT", status: "OPEN", requesterId: "glx_004", createdAt: day("2026-12-10") },
      { number: 1002, title: "Globex payroll export fails", description: "The monthly payroll export stops at 80%.", category: "SOFTWARE", priority: "HIGH", status: "IN_PROGRESS", requesterId: "glx_007", assigneeId: "glx_002", createdAt: day("2026-12-11") },
      { number: 1003, title: "Globex trade show tablets", description: "Three tablets for the Globex stand.\nReason: Trade show in March", category: "HARDWARE", priority: "LOW", status: "AWAITING_APPROVAL", requesterId: "glx_005", approverId: "glx_003", createdAt: day("2026-12-12") },
    ],
  });

  // One waiting for Elena, and one high-risk request that a Globex IT admin reviews next.
  await db.approval.create({ data: { requesterId: "glx_005", approverId: "glx_003", appId: "globex-vault", reason: "Globex renewal contracts", createdAt: day("2026-12-12") } });
  await db.approval.create({
    data: { requesterId: "glx_008", approverId: "glx_006", appId: "aws-production", reason: "Globex release on-call", needsItReview: true, managerApprovedById: "glx_006", managerApprovedAt: day("2026-12-13"), createdAt: day("2026-12-12") },
  });

  // One bad answer that IT hasn't looked at yet.
  const chat = await db.conversation.create({ data: { employeeId: "glx_004", title: "Globex badge printer" } });
  await db.message.createMany({
    data: [
      { conversationId: chat.id, role: "user", content: "The Globex badge printer is offline", createdAt: day("2026-12-10") },
      { conversationId: chat.id, role: "assistant", content: "I opened ticket #1001 for the Globex badge printer.", createdAt: new Date(day("2026-12-10").getTime() + 5000) },
    ],
  });
  await db.fix.create({ data: { employeeId: "glx_004", conversationId: chat.id, problem: "Globex badge printer is offline", category: "HARDWARE", priority: "MEDIUM", article: "Globex printers", section: "Overview", checks: JSON.stringify(["Turn the Globex printer off and on."]), status: "STOPPED", createdAt: day("2026-12-10"), lastAt: day("2026-12-10") } });
  const answer = await db.message.findFirstOrThrow({ where: { conversationId: chat.id, role: "assistant" } });
  await db.feedback.create({ data: { employeeId: "glx_004", messageId: answer.id, vote: "BAD", reason: "OTHER", comment: "The Globex printer has two trays", votedAt: day("2026-12-11") } });
  await db.auditLog.create({ data: { actorId: "glx_004", action: "create_ticket", input: "{}", outcome: "SUCCESS", detail: 'Ticket #1001 opened: "Globex badge printer offline" (urgent priority).', createdAt: day("2026-12-10") } });
  await db.auditHead.create({ data: { before: 1 } });
  await db.aiUse.create({ data: { kind: "CHAT", model: "globex/model", promptTokens: 777, completionTokens: 77, costUsd: 7.77, at: day("2026-12-10") } });
  await db.notification.create({ data: { employeeId: "glx_004", text: "Welcome to Globex Ltd! Your starter apps are ready: Slack.", createdAt: day("2026-12-01") } });
  await db.roleHistory.create({ data: { employeeId: "glx_004", event: "JOINED", newTitle: "Sales Executive", newRole: "EMPLOYEE", newDepartmentId: "SALES", newManagerId: "glx_003", newLocation: "LONDON", source: "PEOPLE_PAGE", changedById: "glx_001", effectiveAt: day("2026-12-01") } });

  console.log(`Seeded Globex Ltd: ${PEOPLE.length} people, ${APPS.length} apps, 3 tickets, 2 approvals`);
}
