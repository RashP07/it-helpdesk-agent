import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { decide, pendingFor, statusText, stepOf } from "@/lib/approvals";

let priya: CurrentUser, rahul: CurrentUser, arjun: CurrentUser, kavya: CurrentUser, meera: CurrentUser, otherIt: CurrentUser;

beforeAll(async () => {
  const byEmail = async (email: string) => (await loadUser({ orgId: ACME, email }))!;
  [priya, rahul, arjun, kavya, meera] = await Promise.all(
    ["priya.sharma", "rahul.verma", "arjun.mehta", "kavya.nair", "meera.iyer"].map((n) => byEmail(`${n}@acme.test`)),
  );
  const it = await db.employee.findFirst({ where: { role: "IT_ADMIN", active: true, id: { not: meera.id } } });
  otherIt = (await loadUser({ id: it!.id }))!;
});

// These tests change shared test data, so they put it back afterwards (other test files rely on the seed).
const created: string[] = [];
const removedGrants: { employeeId: string; appId: string; source: string }[] = [];

async function removeGrant(who: CurrentUser, appId: string) {
  const g = await db.grant.findUnique({ where: { employeeId_appId: { employeeId: who.id, appId } } });
  if (g) {
    removedGrants.push({ employeeId: g.employeeId, appId: g.appId, source: g.source });
    await db.grant.delete({ where: { id: g.id } });
  }
}

async function request(requester: CurrentUser, approver: CurrentUser, appId: string, needsItReview = false) {
  const r = await db.approval.create({
    data: { requesterId: requester.id, approverId: approver.id, appId, reason: "Needed for a project", needsItReview },
  });
  created.push(r.id);
  return r;
}

afterAll(async () => {
  await db.grant.deleteMany({ where: { source: { in: created.map((id) => `APPROVAL:${id}`) } } });
  await db.approval.deleteMany({ where: { id: { in: created } } });
  for (const g of removedGrants) {
    await db.grant.upsert({ where: { employeeId_appId: { employeeId: g.employeeId, appId: g.appId } }, create: g, update: {} });
  }
});

const fresh = (id: string) => db.approval.findUniqueOrThrow({ where: { id }, include: { approver: true } });
const hasGrant = async (who: CurrentUser, appId: string) =>
  !!(await db.grant.findUnique({ where: { employeeId_appId: { employeeId: who.id, appId } } }));

describe("one-step approval (medium-risk app)", () => {
  it("the manager approves: request approved, access granted, audit row written", async () => {
    await removeGrant(priya, "hubspot");
    const r = await request(priya, rahul, "hubspot");
    const result = await decide(rahul, r.id, "APPROVE");
    expect(result.ok).toBe(true);
    expect((await fresh(r.id)).status).toBe("APPROVED");
    expect(await hasGrant(priya, "hubspot")).toBe(true);
    const audit = await db.auditLog.findFirst({ where: { actorId: rahul.id, action: "approve_request" }, orderBy: { createdAt: "desc" } });
    expect(audit?.outcome).toBe("APPROVED");
  });

  it("nobody else can decide it: not another manager, not a colleague, not the requester", async () => {
    const r = await request(priya, rahul, "figma");
    for (const who of [kavya, arjun, priya]) {
      const result = await decide(who, r.id, "APPROVE");
      expect(result.ok).toBe(false);
    }
    expect((await decide(priya, r.id, "APPROVE")).message).toMatch(/your own request/);
    expect((await fresh(r.id)).status).toBe("PENDING");
    const refused = await db.auditLog.findFirst({ where: { actorId: kavya.id, action: "approve_request" }, orderBy: { createdAt: "desc" } });
    expect(refused?.outcome).toBe("DENIED_BY_POLICY");
  });

  it("a decided request can't be decided again", async () => {
    const r = await request(priya, rahul, "figma");
    await decide(rahul, r.id, "DENY", "Use the viewer seat");
    const again = await decide(rahul, r.id, "APPROVE");
    expect(again.ok).toBe(false);
    expect(again.message).toMatch(/already denied/);
  });
});

describe("denying", () => {
  it("needs a reason, which the requester then sees", async () => {
    const r = await request(priya, rahul, "figma");
    expect((await decide(rahul, r.id, "DENY")).ok).toBe(false);
    expect((await decide(rahul, r.id, "DENY", "  ")).ok).toBe(false);
    expect((await decide(rahul, r.id, "DENY", "Use the viewer seat")).ok).toBe(true);
    const after = await fresh(r.id);
    expect(after.status).toBe("DENIED");
    expect(statusText(after)).toBe("Denied: Use the viewer seat");
  });
});

describe("two-step approval (high-risk app)", () => {
  it("manager, then IT: access only after the IT review", async () => {
    await removeGrant(arjun, "aws-production");
    const r = await request(arjun, kavya, "aws-production", true);

    expect((await decide(kavya, r.id, "APPROVE")).message).toMatch(/IT admin reviews it next/);
    const mid = await fresh(r.id);
    expect(mid.status).toBe("PENDING");
    expect(stepOf(mid)).toBe("IT_REVIEW");
    expect(statusText(mid)).toBe("Waiting for IT review");
    expect(await hasGrant(arjun, "aws-production")).toBe(false);

    // It left Kavya's queue and joined the IT admins' queue.
    expect((await pendingFor(kavya)).map((a) => a.id)).not.toContain(r.id);
    expect((await pendingFor(meera)).map((a) => a.id)).toContain(r.id);

    // The manager, and a non-IT employee, can't do the IT step.
    expect((await decide(kavya, r.id, "APPROVE")).message).toMatch(/Only IT admins/);
    expect((await decide(priya, r.id, "APPROVE")).ok).toBe(false);

    expect((await decide(meera, r.id, "APPROVE")).ok).toBe(true);
    expect((await fresh(r.id)).status).toBe("APPROVED");
    expect(await hasGrant(arjun, "aws-production")).toBe(true);
  });

  it("the same IT admin can't approve both steps (four eyes)", async () => {
    const r = await request(arjun, meera, "aws-production", true); // e.g. someone with no manager
    expect((await decide(meera, r.id, "APPROVE")).ok).toBe(true);
    expect((await pendingFor(meera)).map((a) => a.id)).not.toContain(r.id);
    expect((await decide(meera, r.id, "APPROVE")).message).toMatch(/another IT admin/);
    expect((await pendingFor(otherIt)).map((a) => a.id)).toContain(r.id);
    expect((await decide(otherIt, r.id, "APPROVE")).ok).toBe(true);
  });

  it("IT can deny at its step, with a reason", async () => {
    const r = await request(arjun, kavya, "aws-production", true);
    await decide(kavya, r.id, "APPROVE");
    expect((await decide(meera, r.id, "DENY", "Use the staging account")).ok).toBe(true);
    expect((await fresh(r.id)).status).toBe("DENIED");
  });
});

describe("policy is re-checked when deciding", () => {
  it("can't approve an app the requester's department isn't allowed (e.g. they moved team)", async () => {
    const r = await request(priya, rahul, "aws-production", true);
    const result = await decide(rahul, r.id, "APPROVE");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Can't approve/);
    expect(await hasGrant(priya, "aws-production")).toBe(false);
    expect((await decide(rahul, r.id, "DENY", "Not for Sales")).ok).toBe(true);
  });

  it("can't approve for someone who has left", async () => {
    const leaver = await db.employee.findFirstOrThrow({ where: { managerId: rahul.id, id: { not: priya.id }, active: true } });
    const r = await db.approval.create({ data: { requesterId: leaver.id, approverId: rahul.id, appId: "salesforce", reason: "CRM work" } });
    created.push(r.id);
    await db.employee.update({ where: { id: leaver.id }, data: { active: false } });
    try {
      const result = await decide(rahul, r.id, "APPROVE");
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/left the company/);
    } finally {
      await db.employee.update({ where: { id: leaver.id }, data: { active: true } });
    }
  });
});
