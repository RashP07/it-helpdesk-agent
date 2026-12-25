import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { decide } from "@/lib/approvals";
import { applyLeave, applyMove } from "@/lib/jml";
import { POST } from "@/app/api/hr-webhook/route";
import type { Role } from "@/lib/domain";
import { makeHrKey, removeHrKey } from "@/lib/settings";

// Plan Stage 11: role history, notifications, the HR webhook, and the three cases the plan names.
// Like jml.test.ts, every test builds its own people so the demo company stays as it is.

let meera: CurrentUser;
let key: string;
beforeAll(async () => {
  meera = (await loadUser({ orgId: ACME, email: "meera.iyer@acme.test" }))!;
  key = (await makeHrKey(meera)).key!;
});

async function person(departmentId: string, role: Role, managerId: string | null, appIds: string[] = []) {
  const id = randomUUID();
  await db.employee.create({
    data: { id, email: `${id}@acme.test`, name: `Test ${id.slice(0, 6)}`, title: "Developer", role, location: "BANGALORE", departmentId, managerId },
  });
  for (const appId of appIds) await db.grant.create({ data: { employeeId: id, appId, source: "SEED" } });
  return id;
}
const user = async (id: string) => (await loadUser({ id }))!;
const notes = async (id: string) => (await db.notification.findMany({ where: { employeeId: id } })).map((n) => n.text).join(" | ");
const hr = (body: object, secret: string | null = key) =>
  POST(new Request("http://test/api/hr-webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    body: JSON.stringify({ eventId: randomUUID(), ...body }),
  }));

describe("the plan's Stage 11 cases", () => {
  it("a new team lead can approve their team's request straight away", async () => {
    const boss = await person("ENG", "MANAGER", null);
    const arjun = await person("ENG", "EMPLOYEE", boss);
    const dev = await person("ENG", "EMPLOYEE", boss);
    const req = await db.approval.create({ data: { requesterId: dev, approverId: boss, appId: "figma", reason: "Design review" } });

    // Before: Arjun can't decide it.
    expect((await decide(await user(arjun), req.id, "APPROVE", undefined)).ok).toBe(false);

    const r = await applyMove(meera, { employeeId: arjun, title: "Team Lead", role: "MANAGER", departmentId: "ENG", managerId: boss, newReportIds: [dev] });
    expect(r.ok).toBe(true);
    expect((await db.approval.findUniqueOrThrow({ where: { id: req.id } })).approverId).toBe(arjun);
    expect((await decide(await user(arjun), req.id, "APPROVE", undefined)).ok).toBe(true);
    expect(await db.grant.findFirst({ where: { employeeId: dev, appId: "figma" } })).not.toBeNull();
  });

  it("after moving to Sales, AWS access is gone", async () => {
    const dev = await person("ENG", "EMPLOYEE", null, ["aws-production", "github", "slack"]);
    await applyMove(meera, { employeeId: dev, title: "Sales Engineer", role: "EMPLOYEE", departmentId: "SALES", managerId: null });
    const apps = (await db.grant.findMany({ where: { employeeId: dev } })).map((g) => g.appId);
    expect(apps).not.toContain("aws-production");
    expect(apps).not.toContain("github");
    expect(apps).toContain("slack");
    expect(await notes(dev)).toMatch(/AWS Production access was removed/);
  });

  it("a leaver gets no access and can't sign in", async () => {
    const x = await person("SALES", "EMPLOYEE", null, ["slack", "salesforce"]);
    await applyLeave(meera, { employeeId: x });
    expect(await db.grant.count({ where: { employeeId: x } })).toBe(0);
    expect(await loadUser({ id: x })).toBeNull();
  });
});

describe("role history and notifications", () => {
  it("a promotion keeps the old and new values, and tells everyone affected", async () => {
    const boss = await person("ENG", "MANAGER", null);
    const arjun = await person("ENG", "EMPLOYEE", boss);
    const dev = await person("ENG", "EMPLOYEE", boss);
    await applyMove(meera, { employeeId: arjun, title: "Team Lead", role: "MANAGER", departmentId: "ENG", managerId: boss, location: "LONDON", newReportIds: [dev] });

    const h = await db.roleHistory.findFirstOrThrow({ where: { employeeId: arjun } });
    expect([h.event, h.oldRole, h.newRole, h.oldTitle, h.newTitle, h.oldLocation, h.newLocation, h.source, h.changedById])
      .toEqual(["MOVED", "EMPLOYEE", "MANAGER", "Developer", "Team Lead", "BANGALORE", "LONDON", "PEOPLE_PAGE", meera.id]);
    expect(await notes(arjun)).toMatch(/Your role is now Manager: you can approve/);
    expect(await notes(dev)).toMatch(/is now your manager/);
  });

  it("a preview with nothing to change writes no history", async () => {
    const x = await person("HR", "EMPLOYEE", null);
    await applyMove(meera, { employeeId: x, title: "Developer", role: "EMPLOYEE", departmentId: "HR", managerId: null });
    expect(await db.roleHistory.count({ where: { employeeId: x } })).toBe(0);
  });

  it("deciding a request tells the requester", async () => {
    const boss = await person("SALES", "MANAGER", null);
    const rep = await person("SALES", "EMPLOYEE", boss);
    const req = await db.approval.create({ data: { requesterId: rep, approverId: boss, appId: "figma", reason: "Pitch deck" } });
    await decide(await user(boss), req.id, "DENY", "Use the shared seat");
    expect(await notes(rep)).toMatch(/denied your Figma request: Use the shared seat/);
  });
});

describe("HR webhook", () => {
  it("refuses a wrong key, an old key and no key", async () => {
    const old = key;
    expect((await hr({ event: "employee.left", email: "x@acme.test" })).status).toBe(404);
    await removeHrKey(meera);
    expect((await hr({ event: "employee.left", email: "x@acme.test" })).status).toBe(401);
    key = (await makeHrKey(meera)).key!;
    expect((await hr({ event: "employee.left", email: "x@acme.test" }, old)).status).toBe(401);
    expect((await hr({ event: "employee.left", email: "x@acme.test" }, "wrong")).status).toBe(401);
    expect((await hr({ event: "employee.left", email: "x@acme.test" }, null)).status).toBe(401);
  });

  it("rejects bad events and unknown people", async () => {
    expect((await hr({ event: "employee.fired", email: "x@acme.test" })).status).toBe(400);
    expect((await hr({ event: "employee.left", email: "nobody@acme.test" })).status).toBe(404);
  });

  it("a dry run previews without changing anything", async () => {
    const x = await person("ENG", "EMPLOYEE", null, ["github"]);
    const res = await hr({ event: "employee.moved", email: `${x}@acme.test`, department: "SALES", dryRun: true });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.changes.join(" ")).toMatch(/Remove GitHub/);
    expect((await db.employee.findUniqueOrThrow({ where: { id: x } })).departmentId).toBe("ENG");
  });

  it("a role change from HR applies, keeps what wasn't sent, and is recorded as HR", async () => {
    const boss = await person("ENG", "MANAGER", null);
    const x = await person("ENG", "EMPLOYEE", boss);
    const res = await hr({ event: "employee.role_changed", email: `${x}@acme.test`, title: "Team Lead", role: "MANAGER" });
    expect(res.status).toBe(200);
    const e = await db.employee.findUniqueOrThrow({ where: { id: x } });
    expect([e.role, e.title, e.departmentId, e.managerId]).toEqual(["MANAGER", "Team Lead", "ENG", boss]);
    const h = await db.roleHistory.findFirstOrThrow({ where: { employeeId: x } });
    expect([h.source, h.changedById]).toEqual(["HR_SYNC", null]);
    expect(await db.auditLog.findFirst({ where: { actorId: x, action: "jml_move:hr_sync", outcome: "SUCCESS" } })).not.toBeNull();
  });

  it("joiners and leavers from HR", async () => {
    const email = `${randomUUID()}@acme.test`;
    const joined = await hr({ event: "employee.joined", name: "Nisha Rao", email, title: "Recruiter", department: "HR", location: "LONDON" });
    expect(joined.status).toBe(200);
    const n = await db.employee.findFirstOrThrow({ where: { email } });
    expect((await db.grant.findMany({ where: { employeeId: n.id } })).length).toBeGreaterThan(0);
    expect(await db.auditLog.findFirst({ where: { actorId: n.id, action: "jml_join:hr_sync" } })).not.toBeNull();

    expect((await hr({ event: "employee.left", email })).status).toBe(200);
    expect(await loadUser({ orgId: ACME, email })).toBeNull();
    expect((await hr({ event: "employee.left", email })).status).toBe(422); // already left
  });
});
