import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ACME, db } from "./acme";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { runTool } from "@/lib/agent/run-tool";
import { applyLeave, applyMove } from "@/lib/jml";
import { openTicket } from "@/lib/tickets";
import type { Role } from "@/lib/domain";

// Fixes from the Stage 0–12 review (ISSUES.md #2, #6–#9). Each test builds its own people.

let meera: CurrentUser;
beforeAll(async () => {
  meera = (await loadUser({ orgId: ACME, email: "meera.iyer@acme.test" }))!;
});

async function person(departmentId: string, role: Role, managerId: string | null) {
  const id = randomUUID();
  await db.employee.create({
    data: { id, email: `${id}@acme.test`, name: `Test ${id.slice(0, 6)}`, title: "Staff", role, location: "BANGALORE", departmentId, managerId },
  });
  return id;
}
const as = async (id: string) => (await loadUser({ orgId: ACME, email: `${id}@acme.test` }))!;

describe("things happening at the same moment", () => {
  it("two requests for the same app create only one waiting request (#7)", async () => {
    const lead = await person("SALES", "MANAGER", null);
    const rep = await as(await person("SALES", "EMPLOYEE", lead));
    const input = { app: "Figma", reason: "Client pitch deck" };
    const results = await Promise.all([runTool("request_access", input, { user: rep }), runTool("request_access", input, { user: rep })]);
    expect(results.map((r) => r.outcome)).toEqual(["PENDING_APPROVAL", "PENDING_APPROVAL"]);
    expect(await db.approval.count({ where: { requesterId: rep.id, appId: "figma", status: "PENDING" } })).toBe(1);
  });

  it("two requests for a low-risk app both succeed, with one grant (#7)", async () => {
    const dev = await as(await person("ENG", "EMPLOYEE", null));
    const input = { app: "Notion", reason: "Team wiki" };
    const results = await Promise.all([runTool("request_access", input, { user: dev }), runTool("request_access", input, { user: dev })]);
    expect(results.map((r) => r.outcome)).toEqual(["SUCCESS", "SUCCESS"]);
    expect(await db.grant.count({ where: { employeeId: dev.id, appId: "notion" } })).toBe(1);
  });

  it("tickets opened at the same moment all get their own number (#6)", async () => {
    const who = await person("ENG", "EMPLOYEE", null);
    const tickets = await Promise.all(
      Array.from({ length: 5 }, (_, i) => openTicket(db, { title: `Clash ${i}`, description: "Same moment", category: "OTHER", priority: "LOW", requesterId: who })),
    );
    expect(new Set(tickets.map((t) => t.number)).size).toBe(5);
  });
});

describe("audit log failures (#2)", () => {
  it("a tool that ran still reports success if the result can't be added to its audit row", async () => {
    const who = await as(await person("ENG", "EMPLOYEE", null));
    const spy = vi.spyOn(db.auditLog, "update").mockRejectedValueOnce(new Error("database is locked"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runTool("create_ticket", { type: "PROBLEM", title: "Printer jam", description: "Floor 3 printer", category: "HARDWARE" }, { user: who });
    spy.mockRestore();
    quiet.mockRestore();
    expect(r.outcome).toBe("SUCCESS");
    expect(await db.ticket.count({ where: { requesterId: who.id } })).toBe(1);
  });
});

describe("leaver's assigned tickets (#8)", () => {
  it("go back to the IT queue, and the requester is told", async () => {
    const itPerson = await person("IT", "EMPLOYEE", meera.id);
    const requester = await person("SALES", "EMPLOYEE", null);
    const open = await openTicket(db, { title: "VPN broken", description: "x", category: "NETWORK", priority: "HIGH", requesterId: requester });
    const closed = await openTicket(db, { title: "Old one", description: "x", category: "OTHER", priority: "LOW", requesterId: requester });
    await db.ticket.update({ where: { id: open.id }, data: { assigneeId: itPerson, status: "IN_PROGRESS" } });
    await db.ticket.update({ where: { id: closed.id }, data: { assigneeId: itPerson, status: "RESOLVED" } });

    const r = await applyLeave(meera, { employeeId: itPerson });
    expect(r.ok).toBe(true);
    expect(r.changes.join("\n")).toMatch(new RegExp(`Return 1 open ticket.*#${open.number}`));
    expect(await db.ticket.findUniqueOrThrow({ where: { id: open.id } })).toMatchObject({ assigneeId: null, status: "OPEN" });
    // Finished tickets keep their history.
    expect((await db.ticket.findUniqueOrThrow({ where: { id: closed.id } })).assigneeId).toBe(itPerson);
    const note = await db.notification.findFirst({ where: { employeeId: requester } });
    expect(note?.text).toMatch(new RegExp(`#${open.number} will be picked up by someone else`));
  });
});

describe("manager loops (#9)", () => {
  it("refuses a move that would make someone their own manager's manager", async () => {
    const head = await person("ENG", "MANAGER", null);
    const lee = await person("ENG", "MANAGER", head);
    const kavya = await person("ENG", "MANAGER", head);
    // Kavya would report to Lee, and Lee's manager (head) would report to Kavya: a loop.
    const r = await applyMove(meera, { employeeId: kavya, title: "Lead", role: "MANAGER", departmentId: "ENG", managerId: lee, newReportIds: [head] });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/reporting loop/);
    expect((await db.employee.findUniqueOrThrow({ where: { id: kavya } })).managerId).toBe(head);
    expect((await db.employee.findUniqueOrThrow({ where: { id: head } })).managerId).toBeNull();
  });

  it("still allows taking over a team under a new manager", async () => {
    const head = await person("ENG", "MANAGER", null);
    const lee = await person("ENG", "MANAGER", head);
    const kavya = await person("ENG", "EMPLOYEE", head);
    const dev = await person("ENG", "EMPLOYEE", head);
    const r = await applyMove(meera, { employeeId: kavya, title: "Lead", role: "MANAGER", departmentId: "ENG", managerId: lee, newReportIds: [dev] });
    expect(r.ok).toBe(true);
    expect((await db.employee.findUniqueOrThrow({ where: { id: dev } })).managerId).toBe(kavya);
  });
});
