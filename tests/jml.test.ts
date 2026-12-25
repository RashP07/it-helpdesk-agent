import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { applyJoin, applyLeave, applyMove, planMove } from "@/lib/jml";
import type { Role } from "@/lib/domain";

// Every test builds its own small team, so the seeded demo company stays as it is.
let meera: CurrentUser, rahul: CurrentUser;
beforeAll(async () => {
  meera = (await loadUser({ orgId: ACME, email: "meera.iyer@acme.test" }))!;
  rahul = (await loadUser({ orgId: ACME, email: "rahul.verma@acme.test" }))!;
});

async function person(departmentId: string, role: Role, managerId: string | null, title = "Developer", appIds: string[] = []) {
  const id = randomUUID();
  await db.employee.create({
    data: { id, email: `${id}@acme.test`, name: `Test ${id.slice(0, 6)}`, title, role, location: "BANGALORE", departmentId, managerId },
  });
  for (const appId of appIds) await db.grant.create({ data: { employeeId: id, appId, source: "SEED" } });
  return id;
}
const ask = (requesterId: string, approverId: string, appId: string) =>
  db.approval.create({ data: { requesterId, approverId, appId, reason: "Work" } });
const emp = (id: string) => db.employee.findUniqueOrThrow({ where: { id } });
const appsOf = async (id: string) => (await db.grant.findMany({ where: { employeeId: id } })).map((g) => g.appId).sort();

describe("who can run JML", () => {
  it("only IT admins", async () => {
    const lead = await person("ENG", "MANAGER", null);
    const r = await applyLeave(rahul, { employeeId: lead });
    expect(r.ok).toBe(false);
    expect((await emp(lead)).active).toBe(true);
  });

  it("not on yourself", async () => {
    expect((await applyLeave(meera, { employeeId: meera.id })).ok).toBe(false);
    const r = await applyMove(meera, { employeeId: meera.id, title: "Boss", role: "IT_ADMIN", departmentId: "IT", managerId: null });
    expect(r.message).toMatch(/your own job/);
  });
});

describe("joiner", () => {
  it("creates the person with starter apps and a laptop ticket", async () => {
    const lead = await person("ENG", "MANAGER", null);
    const email = `new.${randomUUID().slice(0, 8)}@acme.test`;
    const r = await applyJoin(meera, { name: "Nisha Rao", email, title: "Developer", role: "EMPLOYEE", departmentId: "ENG", managerId: lead, location: "BANGALORE" });
    expect(r.ok).toBe(true);
    const nisha = await db.employee.findFirstOrThrow({ where: { email } });
    expect(nisha.managerId).toBe(lead);
    // All-staff apps + Engineering's low-risk app; GitHub (medium) and AWS (high) still need approval.
    expect(await appsOf(nisha.id)).toEqual(["jira", "notion", "slack", "zoom"]);
    expect(await db.ticket.findFirst({ where: { title: { contains: "Nisha Rao" } } })).not.toBeNull();
    const audit = await db.auditLog.findFirst({ where: { action: "jml_join" }, orderBy: { createdAt: "desc" } });
    expect(audit?.outcome).toBe("SUCCESS");
  });

  it("refuses a duplicate email, and IT admin outside IT", async () => {
    const dup = await applyJoin(meera, { name: "Copy", email: "priya.sharma@acme.test", title: "AE", role: "EMPLOYEE", departmentId: "SALES", managerId: null, location: "BANGALORE" });
    expect(dup.message).toMatch(/already has that email/);
    const admin = await applyJoin(meera, { name: "X Y", email: `x.${randomUUID().slice(0, 6)}@acme.test`, title: "Dev", role: "IT_ADMIN", departmentId: "ENG", managerId: null, location: "LONDON" });
    expect(admin.message).toMatch(/Only people in IT/);
  });
});

describe("mover: promotion to team lead", () => {
  it("preview changes nothing; apply makes them a manager and moves reports and their requests", async () => {
    const head = await person("ENG", "MANAGER", null, "Head of Engineering");
    const senior = await person("ENG", "EMPLOYEE", head, "Senior Developer");
    const junior = await person("ENG", "EMPLOYEE", head, "Developer");
    const request = await ask(junior, head, "github");

    const input = { employeeId: senior, title: "Engineering Team Lead", role: "MANAGER" as const, departmentId: "ENG", managerId: head, newReportIds: [junior] };
    const preview = await planMove(db, meera, input);
    expect(preview.errors).toEqual([]);
    expect(preview.changes.join(" | ")).toMatch(/Role: Employee → Manager \(gets the Approvals page\)/);
    expect((await emp(senior)).role).toBe("EMPLOYEE"); // preview only

    expect((await applyMove(meera, input)).ok).toBe(true);
    const after = await emp(senior);
    expect([after.role, after.title]).toEqual(["MANAGER", "Engineering Team Lead"]);
    expect((await emp(junior)).managerId).toBe(senior);
    expect((await db.approval.findUniqueOrThrow({ where: { id: request.id } })).approverId).toBe(senior);
    // Role is read fresh on every request, so the new lead can open Approvals at once.
    expect((await loadUser({ id: senior }))!.role).toBe("MANAGER");
  });

  it("refuses a reporting loop", async () => {
    const head = await person("ENG", "MANAGER", null);
    const lead = await person("ENG", "MANAGER", head);
    const r = await applyMove(meera, { employeeId: head, title: "Head", role: "MANAGER", departmentId: "ENG", managerId: lead });
    expect(r.message).toMatch(/reports .* to this person/);
  });

  it("refuses reports for someone who isn't a manager", async () => {
    const head = await person("ENG", "MANAGER", null);
    const a = await person("ENG", "EMPLOYEE", head);
    const b = await person("ENG", "EMPLOYEE", head);
    const r = await applyMove(meera, { employeeId: a, title: "Dev", role: "EMPLOYEE", departmentId: "ENG", managerId: head, newReportIds: [b] });
    expect(r.message).toMatch(/Only managers/);
  });
});

describe("mover: new department", () => {
  it("removes apps the new team can't have, keeps shared ones, adds starter apps, fixes requests", async () => {
    const lead = await person("ENG", "MANAGER", null);
    const dev = await person("ENG", "EMPLOYEE", lead, "Developer", ["slack", "zoom", "notion", "jira", "github", "figma"]);
    const awsRequest = await ask(dev, lead, "aws-production");
    const sfRequest = await ask(dev, lead, "salesforce"); // not allowed in ENG today, allowed in SALES

    const r = await applyMove(meera, { employeeId: dev, title: "Sales Engineer", role: "EMPLOYEE", departmentId: "SALES", managerId: rahul.id });
    expect(r.ok).toBe(true);
    // Jira and GitHub are Engineering/IT only; Figma is shared with Sales, so it stays.
    expect(await appsOf(dev)).toEqual(["figma", "notion", "slack", "zoom"]);
    const aws = await db.approval.findUniqueOrThrow({ where: { id: awsRequest.id } });
    expect([aws.status, aws.decisionNote]).toEqual(["DENIED", "Cancelled: moved to Sales"]);
    expect((await db.approval.findUniqueOrThrow({ where: { id: sfRequest.id } })).approverId).toBe(rahul.id);
  });

  it("a manager who moves department hands their team to the person above them", async () => {
    const head = await person("ENG", "MANAGER", null);
    const lead = await person("ENG", "MANAGER", head);
    const dev = await person("ENG", "EMPLOYEE", lead);
    const req = await ask(dev, lead, "github");
    expect((await applyMove(meera, { employeeId: lead, title: "Marketing Lead", role: "MANAGER", departmentId: "MKT", managerId: null })).ok).toBe(true);
    expect((await emp(dev)).managerId).toBe(head);
    expect((await db.approval.findUniqueOrThrow({ where: { id: req.id } })).approverId).toBe(head);
  });
});

describe("leaver", () => {
  it("blocks sign-in, removes access, cancels requests, hands over team and approvals, opens a device ticket", async () => {
    const head = await person("ENG", "MANAGER", null);
    const lead = await person("ENG", "MANAGER", head, "Team Lead", ["slack", "github", "aws-production"]);
    const dev = await person("ENG", "EMPLOYEE", lead);
    await db.device.create({ data: { serial: `T-${randomUUID().slice(0, 8)}`, model: "ThinkPad T14", type: "LAPTOP", purchasedAt: new Date(), warrantyEndsAt: new Date(), ownerId: lead } });
    const own = await ask(lead, head, "figma");
    const waiting = await ask(dev, lead, "github");

    expect((await applyLeave(meera, { employeeId: lead })).ok).toBe(true);
    expect(await loadUser({ id: lead })).toBeNull(); // signed out on their next click
    expect(await appsOf(lead)).toEqual([]);
    expect((await db.approval.findUniqueOrThrow({ where: { id: own.id } })).status).toBe("DENIED");
    expect((await emp(dev)).managerId).toBe(head);
    expect((await db.approval.findUniqueOrThrow({ where: { id: waiting.id } })).approverId).toBe(head);
    const name = (await emp(lead)).name;
    expect(await db.ticket.findFirst({ where: { title: `Leaver: collect devices from ${name}` } })).not.toBeNull();
  });

  it("with no one above, waiting approvals go to an IT admin", async () => {
    const head = await person("ENG", "MANAGER", null);
    const dev = await person("ENG", "EMPLOYEE", head);
    const req = await ask(dev, head, "github");
    await applyLeave(meera, { employeeId: head });
    const approver = await emp((await db.approval.findUniqueOrThrow({ where: { id: req.id } })).approverId);
    expect(approver.role).toBe("IT_ADMIN");
    expect((await emp(dev)).managerId).toBeNull();
  });

  it("can't offboard someone twice", async () => {
    const x = await person("SALES", "EMPLOYEE", null);
    await applyLeave(meera, { employeeId: x });
    expect((await applyLeave(meera, { employeeId: x })).message).toMatch(/already left/);
  });
});
