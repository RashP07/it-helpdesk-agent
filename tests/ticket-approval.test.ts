import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { runTool } from "@/lib/agent/run-tool";
import { applyLeave, applyMove } from "@/lib/jml";
import { decideTicket, ticketStatus, ticketsDecidedBy, ticketsToApprove, ticketsToDo, workTicket } from "@/lib/tickets";
import type { Role } from "@/lib/domain";

let meera: CurrentUser;
const as = async (id: string) => (await loadUser({ id }))!;
async function person(departmentId: string, role: Role = "EMPLOYEE", managerId: string | null = null) {
  const id = randomUUID();
  await db.employee.create({ data: { id, name: `Test ${id.slice(0, 6)}`, email: `${id}@acme.test`, title: "Tester", role, location: "LONDON", departmentId, managerId } });
  return as(id);
}
beforeAll(async () => { meera = (await loadUser({ orgId: ACME, email: "meera.iyer@acme.test" }))!; });

const VSCODE = { type: "REQUEST", title: "Install VS Code", description: "VS Code on the laptop", reason: "Edit web templates", category: "SOFTWARE" };
async function team() {
  const boss = await person("SALES", "MANAGER");
  return { boss, rep: await person("SALES", "EMPLOYEE", boss.id) };
}
async function ask(who: CurrentUser, input: Record<string, unknown> = VSCODE) {
  const r = await runTool("create_ticket", input, { user: who });
  return { r, t: await db.ticket.findFirstOrThrow({ where: { requesterId: who.id }, orderBy: { number: "desc" }, include: { approver: true } }) };
}
const fresh = (id: string) => db.ticket.findUniqueOrThrow({ where: { id }, include: { approver: true } });
const ids = (rows: { id: string }[]) => rows.map((x) => x.id);
const lastNote = async (who: CurrentUser) => (await db.notification.findFirst({ where: { employeeId: who.id }, orderBy: { createdAt: "desc" } }))?.text;

describe("a request for something new", () => {
  it("goes to the manager, then IT, then IT closes it", async () => {
    const { boss, rep } = await team();
    const { r, t } = await ask(rep);
    expect(r.outcome).toBe("PENDING_APPROVAL");
    expect(t).toMatchObject({ status: "AWAITING_APPROVAL", approverId: boss.id });
    expect(t.description).toContain("Reason: Edit web templates");
    expect(ticketStatus(t).text).toBe(`Waiting for ${boss.name}`);
    expect(ids(await ticketsToApprove(boss))).toContain(t.id);
    // IT doesn't see it, and can't act on it, before the manager has said yes.
    expect(ids(await ticketsToDo(meera))).not.toContain(t.id);
    for (const action of ["START", "DONE", "NO"] as const) expect((await workTicket(meera, t.id, action, "because")).message).toMatch(/waiting for the manager/);

    expect((await decideTicket(boss, t.id, "APPROVE")).ok).toBe(true);
    expect(await lastNote(rep)).toMatch(/approved your ticket.*The IT team has it now/);
    expect(ids(await ticketsToApprove(boss))).not.toContain(t.id);
    expect(ids(await ticketsDecidedBy(boss))).toContain(t.id);
    expect(ids(await ticketsToDo(meera))).toContain(t.id);

    expect((await workTicket(meera, t.id, "DONE")).ok).toBe(true);
    expect(await fresh(t.id)).toMatchObject({ status: "CLOSED", closedAs: null, assigneeId: meera.id });
  });

  it("the manager can deny it, with a reason, and it never reaches IT", async () => {
    const { boss, rep } = await team();
    const { t } = await ask(rep);
    expect((await decideTicket(boss, t.id, "DENY", " ")).ok).toBe(false);
    expect((await decideTicket(boss, t.id, "DENY", "Use Notepad++")).ok).toBe(true);
    expect(ticketStatus(await fresh(t.id)).text).toBe("Denied by manager");
    expect(await lastNote(rep)).toMatch(/denied your ticket.*Use Notepad\+\+/);
    expect((await workTicket(meera, t.id, "DONE")).ok).toBe(false);
    expect((await decideTicket(boss, t.id, "APPROVE")).message).toMatch(/already decided/);
  });

  it("IT can deny it after the manager approved", async () => {
    const { boss, rep } = await team();
    const { t } = await ask(rep);
    await decideTicket(boss, t.id, "APPROVE");
    expect((await workTicket(meera, t.id, "NO")).ok).toBe(false);
    expect((await workTicket(meera, t.id, "NO", "Licence not allowed")).ok).toBe(true);
    expect(ticketStatus(await fresh(t.id)).text).toBe("Denied by IT");
    expect(await lastNote(rep)).toMatch(/IT denied your ticket.*Licence not allowed/);
  });

  it("only that manager decides: not the requester, another manager or IT", async () => {
    const { rep } = await team();
    const { t } = await ask(rep);
    const other = await person("SALES", "MANAGER");
    for (const who of [rep, other, meera]) expect((await decideTicket(who, t.id, "APPROVE")).ok).toBe(false);
    expect((await fresh(t.id)).status).toBe("AWAITING_APPROVAL");
    expect(await db.auditLog.count({ where: { actorId: rep.id, action: "approve_ticket", outcome: "DENIED_BY_POLICY" } })).toBe(1);
  });

  it("needs a reason before it opens", async () => {
    const { rep } = await team();
    const r = await runTool("create_ticket", { ...VSCODE, reason: undefined }, { user: rep });
    expect(r.outcome).toBe("ERROR");
    expect(await db.ticket.count({ where: { requesterId: rep.id } })).toBe(0);
  });

  it("with no manager, an IT admin approves it, never the person themselves", async () => {
    const head = await person("SALES", "MANAGER");
    const { t } = await ask(head);
    expect(t.approver).toMatchObject({ role: "IT_ADMIN" });
    expect(t.approverId).not.toBe(head.id);
  });
});

it("a problem goes straight to IT", async () => {
  const { boss, rep } = await team();
  const { r, t } = await ask(rep, { type: "PROBLEM", title: "VPN down", description: "Can't connect", category: "NETWORK", priority: "HIGH" });
  expect(r.outcome).toBe("SUCCESS");
  expect(t).toMatchObject({ status: "OPEN", approverId: null });
  expect(await ticketsToApprove(boss)).toHaveLength(0);
  await workTicket(meera, t.id, "NO", "Duplicate of another ticket");
  expect(ticketStatus(await fresh(t.id)).text).toBe("Closed, not done");
});

describe("job changes while a ticket waits for a manager", () => {
  it("it follows the requester to their new manager", async () => {
    const { rep } = await team();
    const { t } = await ask(rep);
    const newBoss = await person("SALES", "MANAGER");
    const r = await applyMove(meera, { employeeId: rep.id, title: rep.title, role: "EMPLOYEE", departmentId: "SALES", managerId: newBoss.id });
    expect(r.ok).toBe(true);
    expect((await fresh(t.id)).approverId).toBe(newBoss.id);
  });

  it("it moves up when the manager is no longer a manager, or leaves", async () => {
    for (const how of ["demoted", "left"]) {
      const head = await person("SALES", "MANAGER");
      const boss = await person("SALES", "MANAGER", head.id);
      const rep = await person("SALES", "EMPLOYEE", boss.id);
      const { t } = await ask(rep);
      const r = how === "left"
        ? await applyLeave(meera, { employeeId: boss.id })
        : await applyMove(meera, { employeeId: boss.id, title: "Rep", role: "EMPLOYEE", departmentId: "SALES", managerId: head.id });
      expect(r.ok, how).toBe(true);
      expect((await fresh(t.id)).approverId, how).toBe(head.id);
    }
  });

  it("when the requester leaves, it's cancelled", async () => {
    const { rep } = await team();
    const { t } = await ask(rep);
    await applyLeave(meera, { employeeId: rep.id });
    expect(ticketStatus(await fresh(t.id)).text).toBe("Cancelled");
  });
});
