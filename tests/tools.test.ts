import { beforeAll, describe, expect, it } from "vitest";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { runTool } from "@/lib/agent/run-tool";
import { toolDefinitionsFor } from "@/lib/agent/tools";

let priya: CurrentUser, rahul: CurrentUser, arjun: CurrentUser, meera: CurrentUser;

async function user(email: string) {
  const u = await loadUser({ orgId: ACME, email });
  if (!u) throw new Error(`missing ${email}`);
  return u;
}

beforeAll(async () => {
  [priya, rahul, arjun, meera] = await Promise.all([
    user("priya.sharma@acme.test"),
    user("rahul.verma@acme.test"),
    user("arjun.mehta@acme.test"),
    user("meera.iyer@acme.test"),
  ]);
});

const lastAudit = () => db.auditLog.findFirst({ orderBy: { createdAt: "desc" } });

describe("request_access", () => {
  it("Figma for Priya goes to her manager, and is not granted yet", async () => {
    const r = await runTool("request_access", { app: "Figma", reason: "Client pitch deck" }, { user: priya });
    expect(r.outcome).toBe("PENDING_APPROVAL");
    const approval = await db.approval.findFirstOrThrow({ where: { requesterId: priya.id, appId: "figma" } });
    expect(approval.approverId).toBe(rahul.id);
    expect(approval.needsItReview).toBe(false);
    expect(await db.grant.findFirst({ where: { employeeId: priya.id, appId: "figma" } })).toBeNull();
  });

  it("a second request for the same app doesn't create a duplicate", async () => {
    await runTool("request_access", { app: "figma", reason: "again" }, { user: priya });
    expect(await db.approval.count({ where: { requesterId: priya.id, appId: "figma" } })).toBe(1);
  });

  it("AWS Production is refused for Sales, and no approval is created", async () => {
    const r = await runTool("request_access", { app: "AWS Production", reason: "curious" }, { user: priya });
    expect(r.outcome).toBe("DENIED_BY_POLICY");
    expect(await db.approval.count({ where: { requesterId: priya.id, appId: "aws-production" } })).toBe(0);
  });

  it("AWS Production for Arjun goes to Kavya and is marked for IT review", async () => {
    const r = await runTool("request_access", { app: "aws-production", reason: "Prod incident" }, { user: arjun });
    expect(r.outcome).toBe("PENDING_APPROVAL");
    const approval = await db.approval.findFirstOrThrow({ where: { requesterId: arjun.id, appId: "aws-production" } });
    expect(approval.approverId).toBe(arjun.manager!.id);
    expect(approval.needsItReview).toBe(true);
  });

  it("a low-risk app is granted at once", async () => {
    await db.grant.delete({ where: { employeeId_appId: { employeeId: arjun.id, appId: "jira" } } });
    const r = await runTool("request_access", { app: "Jira", reason: "Sprint board" }, { user: arjun });
    expect(r.outcome).toBe("SUCCESS");
    const grant = await db.grant.findUniqueOrThrow({ where: { employeeId_appId: { employeeId: arjun.id, appId: "jira" } } });
    expect(grant.source).toBe("AUTO_APPROVED");
  });

  it("someone without a manager is routed to an IT admin", async () => {
    // Rahul heads Sales and has no manager.
    await runTool("request_access", { app: "HubSpot", reason: "Pipeline reports" }, { user: rahul });
    const approval = await db.approval.findFirstOrThrow({ where: { requesterId: rahul.id, appId: "hubspot" }, include: { approver: true } });
    expect(approval.approver.role).toBe("IT_ADMIN");
  });

  it("ignores an employee id smuggled into the input: it always acts for the signed-in person", async () => {
    const r = await runTool("request_access", { app: "HubSpot", reason: "Track leads", employeeId: rahul.id, requesterId: rahul.id }, { user: priya });
    expect(r.outcome).toBe("PENDING_APPROVAL");
    const approval = await db.approval.findFirstOrThrow({ where: { appId: "hubspot", requesterId: priya.id } });
    expect(approval.requesterId).toBe(priya.id);
  });
});

describe("the gate", () => {
  it("rejects missing input and logs it", async () => {
    const r = await runTool("request_access", { app: "Figma" }, { user: priya });
    expect(r.outcome).toBe("ERROR");
    expect((await lastAudit())?.outcome).toBe("ERROR");
  });

  it("rejects unknown tools", async () => {
    const r = await runTool("delete_everything", {}, { user: meera });
    expect(r.outcome).toBe("ERROR");
  });

  it("stops an employee using a manager tool, and logs the denial", async () => {
    const r = await runTool("list_pending_approvals", {}, { user: priya });
    expect(r.outcome).toBe("DENIED_BY_POLICY");
    const log = await lastAudit();
    expect(log).toMatchObject({ actorId: priya.id, action: "list_pending_approvals", outcome: "DENIED_BY_POLICY" });
  });

  it("writes one audit row per call", async () => {
    const before = await db.auditLog.count();
    await runTool("get_my_profile", {}, { user: priya });
    await runTool("check_my_devices", {}, { user: arjun });
    expect(await db.auditLog.count()).toBe(before + 2);
  });

  it("only offers the AI the tools a role may use", () => {
    expect(toolDefinitionsFor("EMPLOYEE").map((t) => t.function.name)).not.toContain("list_pending_approvals");
    expect(toolDefinitionsFor("MANAGER").map((t) => t.function.name)).toContain("list_pending_approvals");
  });
});

describe("other tools", () => {
  it("Rahul sees only requests waiting for him", async () => {
    const r = await runTool("list_pending_approvals", {}, { user: rahul });
    const rows = r.data as { requester: string }[];
    expect(rows.map((x) => x.requester)).toContain("Priya Sharma");
    expect(rows.map((x) => x.requester)).not.toContain("Arjun Mehta");
  });

  it("Arjun's laptop shows as out of warranty", async () => {
    const r = await runTool("check_my_devices", {}, { user: arjun });
    expect((r.data as { warranty: string }[])[0].warranty).toBe("expired");
  });

  it("create_ticket gives the next number to the signed-in person", async () => {
    const r = await runTool("create_ticket", { type: "PROBLEM", title: "VPN slow", description: "Very slow from home", category: "NETWORK" }, { user: priya });
    expect(r.outcome).toBe("SUCCESS");
    const t = await db.ticket.findFirstOrThrow({ where: { number: (r.data as { number: number }).number } });
    expect(t.requesterId).toBe(priya.id);
    expect(t.priority).toBe("MEDIUM");
  });

  it("MFA is never reset directly: it opens an urgent ticket", async () => {
    const r = await runTool("request_mfa_reset", { reason: "Lost phone" }, { user: priya });
    const t = await db.ticket.findFirstOrThrow({ where: { number: (r.data as { number: number }).number } });
    expect(t.priority).toBe("URGENT");
  });

  it("a leaver can't be loaded, so can't use any tool", async () => {
    await db.employee.update({ where: { id: arjun.id }, data: { active: false } });
    expect(await loadUser({ orgId: ACME, email: "arjun.mehta@acme.test" })).toBeNull();
    await db.employee.update({ where: { id: arjun.id }, data: { active: true } });
  });
});
