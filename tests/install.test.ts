import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { runTool } from "@/lib/agent/run-tool";
import { decide } from "@/lib/approvals";
import { applyLeave, applyMove } from "@/lib/jml";
import { openTicket, ticketStatus, ticketsToDo, workTicket } from "@/lib/tickets";
import type { Role } from "@/lib/domain";

let meera: CurrentUser, boss: CurrentUser;
const as = async (id: string) => (await loadUser({ id }))!;

/** New people for every test, so nothing here touches the seed company. */
async function person(departmentId: string, role: Role = "EMPLOYEE", managerId: string | null = null, laptop = true) {
  const id = randomUUID();
  await db.employee.create({ data: { id, name: `Test ${id.slice(0, 6)}`, email: `${id}@acme.test`, title: "Tester", role, location: "LONDON", departmentId, managerId } });
  if (laptop) await db.device.create({ data: { serial: `T-${id}`, model: "ThinkPad", type: "LAPTOP", purchasedAt: new Date(), warrantyEndsAt: new Date(), ownerId: id } });
  return as(id);
}
beforeAll(async () => {
  meera = (await loadUser({ orgId: ACME, email: "meera.iyer@acme.test" }))!;
  boss = await person("SALES", "MANAGER");
});

const installOf = (who: CurrentUser, appId = "figma") => db.ticket.findFirst({ where: { requesterId: who.id, installAppId: appId } });
const lastNote = async (who: CurrentUser) => (await db.notification.findFirst({ where: { employeeId: who.id }, orderBy: { createdAt: "desc" } }))?.text;

/** Asks for an app the way the agent does, and has the manager approve it. */
async function approved(who: CurrentUser, app = "Figma") {
  const r = await runTool("request_access", { app, reason: "Client pitch deck" }, { user: who });
  const approvalId = (r.data as { approvalId: string }).approvalId;
  return { approvalId, result: await decide(boss, approvalId, "APPROVE") };
}

describe("ask → approve → IT installs → installed", () => {
  it("runs the whole way, and the employee is told at each step", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    const asked = await runTool("request_access", { app: "Figma", reason: "Client pitch deck" }, { user: rep });
    expect(asked.message).toMatch(/IT installs it on your laptop/);
    expect(await installOf(rep)).toBeNull(); // nothing to install before approval

    const { approvalId } = asked.data as { approvalId: string };
    expect((await decide(boss, approvalId, "APPROVE")).message).toMatch(/IT installs it next/);
    const t = (await installOf(rep))!;
    expect(t).toMatchObject({ status: "OPEN", approvalId, category: "SOFTWARE" });
    expect(t.title).toBe("Install Figma on Test's laptop");
    expect(t.description).toContain(`T-${rep.id}`);
    expect(ticketStatus(t).text).toBe("Waiting for IT to install");
    expect(await lastNote(rep)).toMatch(new RegExp(`approved your Figma request.*#${t.number}`));
    expect((await ticketsToDo(meera)).map((x) => x.id)).toContain(t.id);

    expect((await workTicket(meera, t.id, "START")).ok).toBe(true);
    expect(ticketStatus((await installOf(rep))!).text).toBe("IT is installing it");

    const done = await workTicket(meera, t.id, "DONE");
    expect(done.message).toMatch(/Figma is installed/);
    const after = (await installOf(rep))!;
    expect(after).toMatchObject({ status: "CLOSED", assigneeId: meera.id, closeNote: null });
    expect(after.resolvedAt).not.toBeNull();
    expect(ticketStatus(after).text).toBe("Installed");
    expect(await lastNote(rep)).toMatch(/^Figma is installed on your laptop\. Meera Iyer closed/);
    const mine = await runTool("list_my_requests", {}, { user: rep });
    expect(JSON.stringify(mine.data)).toContain("Installed (ticket #");
    const audit = await db.auditLog.findFirst({ where: { actorId: meera.id, action: "complete_ticket" }, orderBy: { createdAt: "desc" } });
    expect(audit).toMatchObject({ outcome: "SUCCESS" });
  });

  it("one click is enough: IT can mark it installed without pressing Start", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    expect((await workTicket(meera, (await installOf(rep))!.id, "DONE")).ok).toBe(true);
  });
});

describe("when there is nothing to install", () => {
  it("apps that open in the browser get no install ticket", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    const { result } = await approved(rep, "HubSpot");
    expect(result.message).toMatch(/now has access/);
    expect(await db.ticket.count({ where: { requesterId: rep.id } })).toBe(0);
  });

  it("a denied request gets no install ticket", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    const r = await runTool("request_access", { app: "Figma", reason: "Pitch deck" }, { user: rep });
    await decide(boss, (r.data as { approvalId: string }).approvalId, "DENY", "Use the viewer seat");
    expect(await installOf(rep)).toBeNull();
  });
});

it("a low-risk laptop app is granted at once and still goes to IT to install", async () => {
  const rep = await person("SALES", "EMPLOYEE", boss.id, false);
  const r = await runTool("request_access", { app: "Slack", reason: "Team chat" }, { user: rep });
  const t = (await installOf(rep, "slack"))!;
  expect(r.message).toContain(`#${t.number}`);
  expect(t.approvalId).toBeNull();
  expect(t.description).toMatch(/none on record/);
  // Asking again explains where it is, and opens no second ticket.
  expect((await runTool("request_access", { app: "Slack", reason: "Team chat" }, { user: rep })).message).toMatch(/hasn't installed it/);
  expect(await db.ticket.count({ where: { requesterId: rep.id } })).toBe(1);
});

describe("who can close tickets", () => {
  it("only IT admins: not the employee, not the manager who approved it", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    const t = (await installOf(rep))!;
    for (const who of [rep, boss]) for (const action of ["START", "DONE", "NO"] as const) {
      expect(await workTicket(who, t.id, action, "because")).toEqual({ ok: false, message: "Only IT admins can work on tickets." });
    }
    expect((await installOf(rep))!.status).toBe("OPEN");
    expect(await db.auditLog.count({ where: { actorId: rep.id, outcome: "DENIED_BY_POLICY" } })).toBe(3);
  });

  it("two IT clicks at the same moment close it once and tell the employee once", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    const t = (await installOf(rep))!;
    const results = await Promise.all([workTicket(meera, t.id, "DONE"), workTicket(meera, t.id, "DONE")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.notification.count({ where: { employeeId: rep.id, text: { startsWith: "Figma is installed" } } })).toBe(1);
  });
});

it("IT can deny an install, with a reason: access is removed, and the person can ask again", async () => {
  const rep = await person("SALES", "EMPLOYEE", boss.id);
  await approved(rep);
  const t = (await installOf(rep))!;
  expect((await workTicket(meera, t.id, "NO", " ")).ok).toBe(false);
  expect((await workTicket(meera, t.id, "NO", "Disk is full")).ok).toBe(true);
  expect(ticketStatus((await installOf(rep))!).text).toBe("Denied by IT");
  expect(await db.grant.count({ where: { employeeId: rep.id, appId: "figma" } })).toBe(0);
  expect(await lastNote(rep)).toMatch(/didn't install Figma: Disk is full.*access was removed/);
  expect((await workTicket(meera, t.id, "DONE")).message).toMatch(/already closed/);
  expect((await runTool("request_access", { app: "Figma", reason: "Disk is bigger now" }, { user: rep })).outcome).toBe("PENDING_APPROVAL");
});

it("ordinary tickets can be worked on and closed too", async () => {
  const rep = await person("SALES");
  const t = await openTicket(db, { title: "VPN drops", description: "x", category: "NETWORK", priority: "HIGH", requesterId: rep.id });
  expect((await workTicket(meera, t.id, "DONE")).ok).toBe(true);
  expect(ticketStatus(await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).text).toBe("Closed");
});

describe("job changes while an install is waiting", () => {
  it("moving to a team that can't use the app closes the install ticket", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    const hr = await person("HR", "MANAGER");
    const r = await applyMove(meera, { employeeId: rep.id, title: "Recruiter", role: "EMPLOYEE", departmentId: "HR", managerId: hr.id });
    expect(r.ok).toBe(true);
    expect(r.changes.join("\n")).toMatch(/Figma no longer needs installing/);
    expect((await installOf(rep))!).toMatchObject({ status: "CLOSED", closeNote: "Not needed: moved to Human Resources" });
  });

  it("leaving closes it, even if the leaver was the one assigned to it", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    await db.ticket.updateMany({ where: { requesterId: rep.id }, data: { assigneeId: rep.id } });
    expect((await applyLeave(meera, { employeeId: rep.id })).ok).toBe(true);
    expect(await installOf(rep)).toMatchObject({ status: "CLOSED", closeNote: "Not needed: left the company" });
  });

  it("IT can't mark it installed if access was removed in the meantime", async () => {
    const rep = await person("SALES", "EMPLOYEE", boss.id);
    await approved(rep);
    await db.grant.deleteMany({ where: { employeeId: rep.id, appId: "figma" } });
    expect((await workTicket(meera, (await installOf(rep))!.id, "DONE")).message).toMatch(/no longer has access/);
  });
});
