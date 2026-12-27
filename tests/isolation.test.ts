import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Every article scores the same, so only the company and role filters decide what comes back.
vi.mock("@/lib/llm", async (orig) => ({
  ...(await orig<typeof import("@/lib/llm")>()),
  embeddingModelName: () => "isolation-embed",
  embed: async (texts: string[]) => ({ vectors: texts.map(() => [1, 1]), costUsd: 0 }),
}));

import { POST } from "@/app/api/hr-webhook/route";
import { runTool } from "@/lib/agent/run-tool";
import { findApprover } from "@/lib/cover";
import { systemPrompt } from "@/lib/agent/prompt";
import { decide, decidedBy, pendingFor } from "@/lib/approvals";
import { isDemoUser } from "@/lib/auth/demo-users";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { getConversation, listConversations, modelHistory, saveUserMessage } from "@/lib/chat/conversations";
import { allCompaniesDb, dbFor, type OrgDb } from "@/lib/db";
import { searchDocs, toBytes } from "@/lib/docs/search";
import { applyJoin, applyLeave, applyMove, hrSync, planLeave, planMove } from "@/lib/jml";
import { checkChatLimit, totalLimit } from "@/lib/rate-limit";
import { makeHrKey } from "@/lib/settings";
import { decideTicket, openTicket, ticketsDecidedBy, ticketsFinished, ticketsToApprove, ticketsToDo, workTicket } from "@/lib/tickets";

// Two companies in one database: Acme (the attacker here) and Globex (the victim). See prisma/seed-globex.ts:
// Globex uses the same department ids, app ids and ticket numbers as Acme on purpose.

const acme = dbFor("acme");
const globex = dbFor("globex");
let meera: CurrentUser, rahul: CurrentUser, priya: CurrentUser; // Acme: IT admin, manager, employee
let nora: CurrentUser, elena: CurrentUser, globexPriya: CurrentUser; // Globex: the same roles

/** Every model in the schema, so a table added later is tested without anyone remembering to. */
const MODELS = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => ({ name: m[1], body: m[2] }));
// Sign-in codes come before any company is known. A test below checks that no company can reach them.
const OWNED = MODELS.filter((m) => m.name !== "Organization" && m.name !== "LoginCode");

type AnyRow = Record<string, unknown>;
type AnyTable = Record<string, (args?: unknown) => Promise<unknown>>;
const table = (db: unknown, model: string) => (db as Record<string, AnyTable>)[model[0].toLowerCase() + model.slice(1)];
/** Finds one exact row, whatever its key is. */
const keyOf = (row: AnyRow) => ("id" in row ? { id: row.id } : { appId: row.appId, departmentId: row.departmentId });

/** Everything Globex has, to prove at the end that nothing in it moved. */
async function everything() {
  const all: Record<string, string[]> = {};
  for (const m of OWNED) {
    const rows = (await table(allCompaniesDb, m.name).findMany({ where: { orgId: "globex" } })) as AnyRow[];
    all[m.name] = rows.map((r) => JSON.stringify(r)).sort();
  }
  return all;
}
let before: Awaited<ReturnType<typeof everything>>;

beforeAll(async () => {
  const user = async (orgId: string, name: string) => (await loadUser({ orgId, email: `${name}@${orgId}.test` }))!;
  [meera, rahul, priya] = [await user("acme", "meera.iyer"), await user("acme", "rahul.verma"), await user("acme", "priya.sharma")];
  [nora, elena, globexPriya] = [await user("globex", "nora.olsen"), await user("globex", "elena.rossi"), await user("globex", "priya.sharma")];
  for (const [db, content] of [[acme, "Acme article"], [globex, "Globex article"]] as [OrgDb, string][]) {
    await db.docChunk.create({ data: { docSlug: "iso", docTitle: content, section: "S", content, roles: "all", model: "isolation-embed", embedding: toBytes([1, 1]) } });
  }
  before = await everything();
});

afterAll(async () => {
  await allCompaniesDb.docChunk.deleteMany({ where: { model: "isolation-embed" } });
});

describe("every table belongs to a company", () => {
  it.each(OWNED)("$name has a company, and every link to another table includes it", ({ body }) => {
    expect(body).toMatch(/^\s*orgId\s+String/m);
    const links = [...body.matchAll(/@relation\([^)]*?fields: \[([^\]]*)\]/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const fields of links) expect(fields.split(", ")[0]).toBe("orgId");
  });

  it("Globex has at least one row in every table, so the tests below test something", () => {
    for (const m of OWNED) expect(before[m.name].length, m.name).toBeGreaterThan(0);
  });
});

describe.each(OWNED)("Acme's database client and Globex's $name", ({ name }) => {
  let victim: AnyRow;
  let key: AnyRow;
  const t = () => table(acme, name);
  beforeAll(async () => {
    victim = (await table(allCompaniesDb, name).findFirst({ where: { orgId: "globex" } })) as AnyRow;
    key = keyOf(victim);
  });
  /** App and department ids exist in both companies, so what comes back may be Acme's own row. Never Globex's. */
  const notGlobex = (row: unknown) => expect((row as AnyRow | null)?.orgId ?? "acme").toBe("acme");

  it("can't read it: not by listing, by id or by counting", async () => {
    for (const row of (await t().findMany()) as AnyRow[]) expect(row.orgId).toBe("acme");
    for (const row of (await t().findMany({ where: { OR: [key, {}] } })) as AnyRow[]) expect(row.orgId).toBe("acme");
    notGlobex(await t().findFirst({ where: key }));
    if (typeof key.id === "string" && key.id.startsWith("glx")) expect(await t().findUnique({ where: key })).toBeNull();
    expect(await t().count()).toBe(await table(allCompaniesDb, name).count({ where: { orgId: "acme" } }));
  });

  it("can't ask for it by naming the company", async () => {
    await expect(async () => t().findMany({ where: { orgId: "globex" } })).rejects.toThrow(/another company/);
    await expect(async () => t().deleteMany({ where: { orgId: "globex" } })).rejects.toThrow(/another company/);
    expect(((await t().findMany({ where: { OR: [{ orgId: "globex" }] } })) as AnyRow[]).length).toBe(0);
    expect(((await t().findMany({ where: { NOT: { orgId: "acme" } } })) as AnyRow[]).length).toBe(0);
  });

  it("can't create in it, or move a row into it", async () => {
    await expect(async () => t().create({ data: { ...victim, id: randomUUID() } })).rejects.toThrow(/another company/);
    await expect(async () => t().createMany({ data: [{ ...victim, id: randomUUID() }] })).rejects.toThrow(/another company/);
    await expect(async () => t().updateMany({ where: {}, data: { orgId: "globex" } })).rejects.toThrow(/can't be moved/);
  });

  it("can't change or delete it", async () => {
    // Keys that also exist at Acme would hit Acme's own row, so aim with a column only Globex's row matches.
    const only = { AND: [key, { org: { name: "Globex Ltd" } }] };
    const same = { ...key };
    expect(((await t().updateMany({ where: only, data: same })) as { count: number }).count).toBe(0);
    expect(((await t().deleteMany({ where: only })) as { count: number }).count).toBe(0);
    if (typeof victim.id !== "string" || name === "App" || name === "Department" || name === "Office") return;
    await expect(async () => t().update({ where: { id: victim.id }, data: { id: victim.id } })).rejects.toThrow();
    await expect(async () => t().delete({ where: { id: victim.id } })).rejects.toThrow();
  });
});

describe("ways around the client", () => {
  it("the limit holds inside a transaction", async () => {
    await acme.$transaction(async (tx) => {
      expect(await tx.employee.findUnique({ where: { id: nora.id } })).toBeNull();
      expect((await tx.ticket.updateMany({ where: { requesterId: globexPriya.id }, data: { status: "CLOSED" } })).count).toBe(0);
    });
  });

  it("a failed transaction still undoes everything", async () => {
    const id = randomUUID();
    await expect(
      acme.$transaction(async (tx) => {
        await tx.notification.create({ data: { id, employeeId: priya.id, text: "x" } });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await acme.notification.findUnique({ where: { id } })).toBeNull();
  });

  it("raw SQL is off, in and out of transactions", async () => {
    const raw = acme as unknown as typeof allCompaniesDb;
    await expect(async () => raw.$queryRawUnsafe('SELECT * FROM "Ticket"')).rejects.toThrow(/Raw SQL/);
    await expect(async () => raw.$queryRaw`SELECT 1`).rejects.toThrow(/Raw SQL/);
    await expect(async () => raw.$executeRawUnsafe('DELETE FROM "Ticket"')).rejects.toThrow(/Raw SQL/);
    await expect(raw.$transaction(async (tx) => tx.$queryRawUnsafe('SELECT * FROM "Ticket"'))).rejects.toThrow(/Raw SQL/);
  });

  it("a write nested in another write is refused", async () => {
    // Without the guard, connecting Globex's notification to Rahul would move it to Acme.
    const theirs = await globex.notification.findFirstOrThrow();
    const steal = { notifications: { connect: { id: theirs.id } } };
    await expect(async () => acme.employee.update({ where: { id: rahul.id }, data: steal })).rejects.toThrow(/nested writes aren't allowed/);
    expect((await allCompaniesDb.notification.findUniqueOrThrow({ where: { id: theirs.id } })).orgId).toBe("globex");
  });

  it("upsert can't reach the other company's row", async () => {
    const row = { id: globexPriya.id, email: "x@acme.test", name: "X", title: "X", location: "LONDON", departmentId: "IT" };
    await expect(acme.employee.upsert({ where: { id: globexPriya.id }, create: row, update: { name: "Hacked" } })).rejects.toThrow();
  });

  it("a company reads only its own record, and can't change any", async () => {
    expect((await acme.organization.findMany()).map((o) => o.id)).toEqual(["acme"]);
    await expect(async () => acme.organization.findFirst({ where: { id: "globex" } })).rejects.toThrow(/another company/);
    await expect(async () => acme.organization.update({ where: { id: "acme" }, data: { name: "X" } })).rejects.toThrow(/isn't allowed/);
    // Through its own record it can't reach the other one either.
    const org = await acme.organization.findFirst({ include: { employees: true } });
    expect(org!.employees.every((e) => e.orgId === "acme")).toBe(true);
  });

  it("without a company there is no client", () => {
    expect(() => dbFor("")).toThrow(/needs a company/);
  });
});

describe("the database itself, if code ever gets it wrong", () => {
  it("refuses a row with no company", async () => {
    await expect(allCompaniesDb.notification.create({ data: { employeeId: priya.id, text: "x" } })).rejects.toThrow();
  });

  it("refuses a link from one company to another", async () => {
    const orgId = "acme";
    await expect(acme.approval.create({ data: { requesterId: globexPriya.id, approverId: rahul.id, appId: "figma", reason: "x" } })).rejects.toThrow();
    await expect(acme.approval.create({ data: { requesterId: priya.id, approverId: elena.id, appId: "figma", reason: "x" } })).rejects.toThrow();
    await expect(acme.employee.update({ where: { id: priya.id }, data: { managerId: elena.id } })).rejects.toThrow();
    await expect(acme.grant.create({ data: { employeeId: priya.id, appId: "globex-vault", source: "x" } })).rejects.toThrow();
    await expect(allCompaniesDb.notification.create({ data: { orgId, employeeId: globexPriya.id, text: "x" } })).rejects.toThrow();
  });
});

describe("Acme's people using the app against Globex", () => {
  const globexTicket = (number: number) => globex.ticket.findFirstOrThrow({ where: { number } });
  const globexRequest = (appId: string) => globex.approval.findFirstOrThrow({ where: { appId } });

  it("an IT admin's lists hold only their own company", async () => {
    const lists = [await ticketsToDo(meera), await ticketsFinished(meera, 1000), await pendingFor(meera), await decidedBy(meera, 1000), await ticketsToApprove(meera), await ticketsDecidedBy(meera, 1000)];
    for (const row of lists.flat()) expect(row.orgId).toBe("acme");
    // Nora sees hers: Lucas's AWS request is at the IT step in Globex.
    expect((await pendingFor(nora)).map((a) => a.reason)).toEqual(["Globex release on-call"]);
    expect((await ticketsToDo(nora)).map((t) => t.number)).toEqual([1001, 1002]);
  });

  it("an IT admin can't work on their ticket, approve their request or do their IT review", async () => {
    const t = await globexTicket(1001);
    for (const action of ["START", "DONE", "NO"] as const) {
      expect(await workTicket(meera, t.id, action, "no reason")).toEqual({ ok: false, message: "That ticket doesn't exist." });
    }
    const aws = await globexRequest("aws-production");
    for (const d of ["APPROVE", "DENY"] as const) {
      expect(await decide(meera, aws.id, d, "no reason")).toEqual({ ok: false, message: "That request doesn't exist." });
    }
  });

  it("a manager can't decide their requests or tickets, and gets the same answer as for a made-up id", async () => {
    const waiting = await globexTicket(1003);
    const real = await decideTicket(rahul, waiting.id, "APPROVE");
    expect(real).toEqual(await decideTicket(rahul, "made-up", "APPROVE"));
    const vault = await globexRequest("globex-vault");
    expect(await decide(rahul, vault.id, "APPROVE")).toEqual(await decide(rahul, "made-up", "APPROVE"));
  });

  it("an IT admin can't move, offboard or see their people", async () => {
    const move = { employeeId: globexPriya.id, title: "Mine", role: "EMPLOYEE" as const, departmentId: "IT", managerId: meera.id };
    expect((await applyMove(meera, move)).ok).toBe(false);
    expect((await applyLeave(meera, { employeeId: globexPriya.id })).ok).toBe(false);
    for (const p of [await planMove(acme, meera, move), await planLeave(acme, meera, { employeeId: globexPriya.id })]) {
      expect(JSON.stringify(p)).not.toMatch(/Globex|Elena/);
      expect(p.ops).toEqual([]);
    }
  });

  it("an IT admin can't put their people into Acme's teams, or Acme's people under them", async () => {
    const base = { title: priya.title, role: "EMPLOYEE" as const, departmentId: "SALES" };
    expect((await applyMove(meera, { ...base, employeeId: priya.id, managerId: elena.id })).message).toBe("The chosen manager isn't an active employee.");
    const steal = await applyMove(meera, { employeeId: rahul.id, title: rahul.title, role: "MANAGER", departmentId: "SALES", managerId: null, newReportIds: [globexPriya.id] });
    expect(steal).toMatchObject({ ok: false, message: "Some of the chosen reports aren't active employees." });
    const join = await applyJoin(meera, { ...base, name: "New Person", email: "new.person@acme.test", managerId: elena.id, location: "LONDON" });
    expect(join.ok).toBe(false);
  });

  it("nobody can open, read or write their chats", async () => {
    const [chat] = await listConversations(globexPriya);
    expect(await getConversation(priya, chat.id)).toBeNull();
    expect(await modelHistory(priya, chat.id)).toEqual([]);
    await expect(saveUserMessage(priya, chat.id, "hello")).rejects.toThrow();
  });

  it("someone with no manager is sent to an IT admin of their own company", async () => {
    const alone = async (db: OrgDb) => {
      const id = randomUUID();
      await db.employee.create({ data: { id, email: `${id}@x.test`, name: "Alone", title: "T", location: "LONDON", departmentId: "ENG" } });
      const approver = await findApprover((await loadUser({ id }))!);
      await db.employee.delete({ where: { id } });
      return approver!.id;
    };
    expect(await acme.employee.count({ where: { id: await alone(acme) } })).toBe(1);
    expect(await globex.employee.count({ where: { id: await alone(globex) } })).toBe(1);
  });
});

describe("the agent's tools", () => {
  it("list only the person's own company, for two people with the same name", async () => {
    const seen = async (user: CurrentUser) => {
      const out = [];
      for (const t of ["get_my_profile", "list_apps", "list_my_requests", "list_my_tickets", "check_my_devices"]) out.push(await runTool(t, {}, { user }));
      return JSON.stringify(out);
    };
    expect(await seen(priya)).not.toMatch(/globex|GLX-/i);
    expect(await seen(globexPriya)).not.toMatch(/acme|HubSpot|Rahul/i);
    expect(await seen(globexPriya)).toMatch(/Globex badge printer offline/);
  });

  it("an app only the other company has doesn't exist", async () => {
    const r = await runTool("request_access", { app: "Globex Vault", reason: "Renewal contracts" }, { user: priya });
    expect(r).toMatchObject({ outcome: "ERROR", message: expect.stringContaining('No app is called exactly "Globex Vault", so nothing was requested. Use list_apps') });
  });

  it("a manager's waiting list is their own company's", async () => {
    expect(JSON.stringify(await runTool("list_pending_approvals", {}, { user: rahul }))).not.toMatch(/globex/i);
    expect(JSON.stringify(await runTool("list_pending_approvals", {}, { user: meera }))).not.toMatch(/globex/i);
  });

  it("help articles come from their own company, whatever the role", async () => {
    expect((await searchDocs("article", meera)).map((h) => h.title)).toEqual(["Acme article"]);
    expect((await searchDocs("article", nora)).map((h) => h.title)).toEqual(["Globex article"]);
  });

  it("the instructions name the person's own company", () => {
    expect(systemPrompt(priya)).toContain("at Acme Corp.");
    expect(systemPrompt(priya)).not.toMatch(/Globex/);
    expect(systemPrompt(globexPriya)).toContain("at Globex Ltd.");
    expect(systemPrompt(globexPriya)).not.toMatch(/Acme/);
  });
});

describe("signing in, HR events and limits", () => {
  it("the same email in another company isn't the demo person", async () => {
    expect(isDemoUser({ orgId: "acme", email: "meera.iyer@acme.test" })).toBe(true);
    expect(isDemoUser({ orgId: "globex", email: "meera.iyer@acme.test" })).toBe(false);
    expect(await loadUser({ orgId: "acme", email: globexPriya.email })).toBeNull();
    expect((await loadUser({ id: globexPriya.id }))!.org).toMatchObject({ id: "globex", name: "Globex Ltd" });
  });

  it("an HR event for Acme can't touch Globex's people", async () => {
    const { key } = await makeHrKey(meera);
    const send = async (body: object) => (await POST(new Request("http://x/api/hr-webhook", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ eventId: randomUUID(), ...body }) }))).status;
    expect(await send({ event: "employee.left", email: globexPriya.email })).toBe(404);
    expect(await send({ event: "employee.moved", email: globexPriya.email, title: "Mine" })).toBe(404);
    expect(await send({ event: "employee.moved", email: priya.email, managerEmail: elena.email })).toBe(404);
    // An event id Globex already used is still free at Acme, and tells Acme nothing about it.
    expect(await send({ eventId: "globex-hr-1", event: "employee.left", email: "nobody@acme.test" })).toBe(404);
    expect((await applyLeave(hrSync(meera.org), { employeeId: globexPriya.id })).ok).toBe(false);
  });

  it("a busy company doesn't use up another company's messages", async () => {
    process.env.RATE_LIMIT_TOTAL_PER_HOUR = "1";
    const chat = await acme.conversation.create({ data: { employeeId: rahul.id } });
    try {
      // Connected accounts raise the limit, and other test files may have left some.
      for (let n = totalLimit(await acme.account.count()); n > 0; n--) await saveUserMessage(rahul, chat.id, "hi");
      expect((await checkChatLimit(priya)).ok).toBe(false);
      expect((await checkChatLimit(globexPriya)).ok).toBe(true);
    } finally {
      delete process.env.RATE_LIMIT_TOTAL_PER_HOUR;
      await acme.conversation.delete({ where: { id: chat.id } });
    }
  });
});

describe("at the end", () => {
  it("nothing at Globex changed, in any table", async () => {
    const after = await everything();
    // Priya at Globex used the agent above, so her own actions are in her own company's audit log. Nothing else is new.
    const hers = after.AuditLog.filter((row) => !before.AuditLog.includes(row)).map((row) => JSON.parse(row));
    expect(new Set(hers.map((r) => r.actorId))).toEqual(new Set([globexPriya.id]));
    after.AuditLog = after.AuditLog.filter((row) => before.AuditLog.includes(row));
    // The counter of her company's log moved on by exactly those rows, and is otherwise the same.
    const [was, is] = [before, after].map((all) => JSON.parse(all.AuditHead[0]));
    expect(is).toEqual({ ...was, lastSeq: was.lastSeq + hers.length, seal: is.seal, sealKey: is.sealKey });
    after.AuditHead = before.AuditHead;
    // Nora at Globex searched the help articles above, so its price is in Globex's own costs. Just that one.
    const costs = after.AiUse.filter((row) => !before.AiUse.includes(row)).map((row) => JSON.parse(row));
    expect(costs).toEqual([expect.objectContaining({ orgId: "globex", kind: "SEARCH", model: "isolation-embed" })]);
    after.AiUse = after.AiUse.filter((row) => before.AiUse.includes(row));
    for (const m of OWNED) expect(after[m.name], m.name).toEqual(before[m.name]);
  });

  it("each company counts its own tickets", async () => {
    const t = await openTicket(globex, { title: "Globex next", description: "x", category: "OTHER", priority: "LOW", requesterId: globexPriya.id });
    expect(t.number).toBe(1004);
    expect(t.orgId).toBe("globex");
    expect(await acme.ticket.count({ where: { number: 1001 } })).toBe(1);
    expect(await globex.ticket.count({ where: { number: 1001 } })).toBe(1);
    await globex.ticket.delete({ where: { id: t.id } });
  });
});
