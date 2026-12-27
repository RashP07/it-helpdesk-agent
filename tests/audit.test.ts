// Stage 10: who did what and why, the story of one request, the file for an auditor, and noticing changed records.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { GET } from "@/app/(app)/audit/download/route";
import { runTool } from "@/lib/agent/run-tool";
import { promptVersion } from "@/lib/agent/version";
import { decide } from "@/lib/approvals";
import { auditProblems, checkAudit, isClean, lastCheck, sealState, writeAudit, writeAuditAlone, type AuditEntry } from "@/lib/audit";
import { ACTIONS, auditFile, cell, doneBy, readFilters, searchAudit, storyOf, toParams, whyHas } from "@/lib/audit-view";
import type { CurrentUser } from "@/lib/auth/load-user";
import { loadUser } from "@/lib/auth/load-user";
import { change } from "@/lib/change";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { watchAudit } from "@/lib/jobs/audit";
import { removeAppAccess } from "@/lib/people";
import { decideTicket, workTicket } from "@/lib/tickets";
import { wipe } from "../prisma/seed-globex";

let current: CurrentUser | null = null;
vi.mock("@/lib/auth/current-user", () => ({ getCurrentUser: async () => current }));

/** A company of its own for each test, so changing its log bothers nobody. */
type Company = { id: string; db: ReturnType<typeof dbFor>; boss: CurrentUser; lead: CurrentUser; ann: CurrentUser; second: CurrentUser };
const made: string[] = [];
// Other tests run the jobs of every company there is.
afterAll(async () => {
  for (const id of made) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
}, 60_000);
async function company(): Promise<Company> {
  const id = `audit-${randomUUID().slice(0, 8)}`;
  await allCompaniesDb.organization.create({ data: { id, name: id } });
  made.push(id);
  const db = dbFor(id);
  for (const d of ["IT", "ENG"]) await db.department.create({ data: { id: d, name: d } });
  await db.office.create({ data: { id: "MAIN", name: "Main" } });
  const add = (key: string, name: string, role: string, managerId: string | null, orgAdmin = false) =>
    db.employee.create({ data: { id: `${id}-${key}`, email: `${key}@${id}.test`, name, title: "T", role, orgAdmin, managerId, location: "MAIN", departmentId: role === "IT_ADMIN" ? "IT" : "ENG" } });
  await add("boss", "Bea Boss", "IT_ADMIN", null, true);
  await add("second", "Sid Second", "IT_ADMIN", null);
  await add("lead", "Lou Lead", "MANAGER", null);
  await add("ann", "Ann Able", "EMPLOYEE", `${id}-lead`);
  const app = (key: string, name: string, risk: string, needsInstall = false, allStaff = true) => db.app.create({ data: { id: key, name, description: name, risk, allStaff, needsInstall } });
  await app("low", "Lowly", "LOW");
  await app("mid", "Middly", "MEDIUM", true);
  await app("high", "Highly", "HIGH");
  await app("no", "Nopely", "LOW", false, false);
  const user = async (key: string) => (await loadUser({ id: `${id}-${key}` }))!;
  return { id, db, boss: await user("boss"), second: await user("second"), lead: await user("lead"), ann: await user("ann") };
}
const by = { model: "test/model", promptVersion: "v1", conversationId: "chat-1" };
const NONE = readFilters({});
const entry = (actor: CurrentUser, more: Partial<AuditEntry> = {}): AuditEntry => ({ actorId: actor.id, action: "person_edit", input: {}, outcome: "SUCCESS", detail: "x", ...more });
const read = async (lines: AsyncGenerator<string>) => { let all = ""; for await (const l of lines) all += l; return all; };
const ask = async (c: Company, app: string) => {
  const r = await runTool("request_access", { app, reason: "For the launch" }, { user: c.ann, by });
  return { r, id: (await c.db.approval.findFirst({ where: { requesterId: c.ann.id, status: "PENDING" } }))?.id ?? "" };
};

let c: Company; // for tests that only read, or add to, the log
beforeAll(async () => { c = await company(); });

describe("every action can be explained", () => {
  it("the agent's actions keep the rule, the model, the instructions and the request, and the model doesn't see them", async () => {
    const { r, id } = await ask(c, "Middly");
    expect(r).toMatchObject({ outcome: "PENDING_APPROVAL" });
    expect(Object.keys(r).sort()).toEqual(["data", "message", "outcome"]);
    const row = await c.db.auditLog.findFirstOrThrow({ where: { action: "request_access" } });
    expect(row).toMatchObject({ requestId: id, model: "test/model", promptVersion: "v1", conversationId: "chat-1", outcome: "PENDING_APPROVAL", rule: "Middly is medium risk, so it needs a manager's approval." });
    expect(sealState(row)).toBe("OK"); // sealed again after the result was filled in
  });

  it("a refusal keeps the rule too, and a lookup keeps the model", async () => {
    await runTool("request_access", { app: "Nopely", reason: "Why not" }, { user: c.ann, by });
    expect((await c.db.auditLog.findFirstOrThrow({ where: { outcome: "DENIED_BY_POLICY" } })).rule).toMatch(/Nopely is only available to/);
    await runTool("list_apps", {}, { user: c.ann, by });
    expect(await c.db.auditLog.findFirst({ where: { action: "list_apps" } })).toMatchObject({ model: "test/model", rule: null });
  });

  it("changes on a page name the person they're about", async () => {
    await change(c.boss, "person_edit", { employeeId: c.ann.id }, { notAllowed: null }, async () => "Changed.");
    expect(await c.db.auditLog.findFirst({ where: { action: "person_edit", actorId: c.boss.id } })).toMatchObject({ subjectId: c.ann.id });
  });

  it("the version of the instructions is short, and the same each time", () => {
    expect(promptVersion()).toMatch(/^[0-9a-f]{8}$/);
    expect(promptVersion()).toBe(promptVersion());
  });

  it("every action in the code has a plain name", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.name === "generated" ? [] : f.isDirectory() ? files(path.join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [path.join(dir, f.name)] : []));
    const found = new Set<string>();
    for (const file of files("src")) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\bchange\(\s*\w+,\s*([^)]{0,60}?),/g)) for (const n of m[1].matchAll(/"([a-z]+_[a-z_]+)"/g)) found.add(n[1]);
      for (const m of text.matchAll(/(?:action:|audit\(actor,|recorded\(actor,|apply\()([^\n]{0,80})/g)) for (const n of m[1].matchAll(/"([a-z]+_[a-z_]+)"/g)) found.add(n[1]);
      if (file.includes(path.join("agent", "tools"))) for (const m of text.matchAll(/name: "([a-z]+_[a-z_]+)"/g)) found.add(m[1]);
    }
    for (const n of ["START", "DONE", "NO", "HOLD", "RESUME"]) found.add(new RegExp(`${n}: "([a-z]+_ticket)"`).exec(readFileSync("src/lib/tickets.ts", "utf8"))![1]);
    expect(found.size).toBeGreaterThan(50);
    expect([...found].filter((a) => !ACTIONS[a])).toEqual([]);
  });
});

describe("the story of one request", () => {
  it("tells it from the first question to the installed app, with each reason", async () => {
    const c = await company();
    const { id } = await ask(c, "Middly");
    await decide(c.boss, id, "APPROVE"); // not theirs to decide
    await decide(c.lead, id, "APPROVE");
    const t = await c.db.ticket.findFirstOrThrow({ where: { approvalId: id } });
    await workTicket(c.boss, t.id, "START");
    await workTicket(c.boss, t.id, "DONE");
    const s = (await storyOf(c.boss, { request: id }))!;
    expect(s.title).toBe("Middly for Ann Able");
    expect(s.reason).toBe("For the launch");
    expect(s.steps.map((x) => x.title)).toEqual(["Ann Able: asked for an app", "Bea Boss: approved an app (not allowed)", "Lou Lead: approved an app", "Bea Boss: started on a ticket", "Bea Boss: finished a ticket"]);
    expect(s.steps.map((x) => x.status)).toEqual(["done", "failed", "done", "done", "done"]);
    expect(s.steps[2].rule).toBe("This request was sent to Lou Lead to decide.");
    expect(s.steps.every((x) => x.record?.state === "OK")).toBe(true);
    expect(s.now).toEqual({ text: "Ann Able has Middly now. Installed.", tone: "ok" });
    // The ticket and any one row lead to the same story.
    const row = await c.db.auditLog.findFirstOrThrow({ where: { action: "complete_ticket" } });
    for (const other of [{ ticket: t.id }, { entry: row.id }]) expect((await storyOf(c.boss, other))!.steps.map((x) => x.key)).toEqual(s.steps.map((x) => x.key));

    // Taken away later: it says so, and by whom.
    await removeAppAccess(c.boss, { employeeId: c.ann.id, appId: "mid" });
    const after = (await storyOf(c.boss, { request: id }))!;
    expect(after.steps.at(-1)!.title).toBe("Bea Boss: removed an app");
    expect(after.now!.text).toBe("Ann Able doesn't have Middly any more.");
  });

  it("a high-risk app shows both approvals and the rule for the second", async () => {
    const c = await company();
    const { id } = await ask(c, "Highly");
    await decide(c.lead, id, "APPROVE");
    expect((await storyOf(c.boss, { request: id }))!.now!.text).toBe("Waiting for IT review. Ann Able doesn't have Highly yet.");
    await decide(c.boss, id, "APPROVE");
    const s = (await storyOf(c.boss, { request: id }))!;
    expect(s.steps).toHaveLength(3);
    expect(s.steps[2].rule).toMatch(/high risk, so an IT admin who didn't do the first approval/);
  });

  it("says who a stand-in decided for", async () => {
    const c = await company();
    const now = new Date();
    await c.db.employee.update({ where: { id: c.lead.id }, data: { standInId: c.second.id, standInFrom: new Date(+now - 864e5), standInUntil: new Date(+now + 3 * 864e5) } });
    const { id } = await ask(c, "Middly");
    await decide(c.second, id, "DENY", "Not this year");
    const s = (await storyOf(c.boss, { request: id }))!;
    expect(s.steps.at(-1)).toMatchObject({ status: "failed", rule: "Sid Second is standing in for Lou Lead, who this request was sent to." });
    expect(s.now!.text).toBe("The request was closed, and Ann Able doesn't have Middly.");
  });

  it("fills in steps without a record from the request, and says they have none", async () => {
    const c = await company();
    const at = (h: number) => new Date(Date.UTC(2026, 0, 5, h));
    const a = await c.db.approval.create({ data: { requesterId: c.ann.id, approverId: c.lead.id, appId: "high", reason: "Old one", needsItReview: true, status: "APPROVED", createdAt: at(9), managerApprovedById: c.lead.id, managerApprovedAt: at(10), decidedById: c.boss.id, decidedAt: at(12) } });
    // A row from before Stage 10: no number, and the request only named in its input.
    await c.db.auditLog.create({ data: { actorId: c.boss.id, action: "approve_request", input: JSON.stringify({ approvalId: a.id }), outcome: "APPROVED", detail: "Approved", createdAt: at(12) } });
    const s = (await storyOf(c.boss, { request: a.id }))!;
    expect(s.steps.map((x) => [x.title, x.record?.state ?? "none"])).toEqual([["Ann Able: asked for Highly", "none"], ["Lou Lead: approved Highly", "none"], ["Bea Boss: approved an app", "OLD"]]);
  });

  it("a ticket the manager approved has a story too", async () => {
    const c = await company();
    await runTool("create_ticket", { type: "REQUEST", title: "Second monitor", description: "Need one", reason: "Two screens", category: "HARDWARE" }, { user: c.ann, by });
    const t = await c.db.ticket.findFirstOrThrow({ where: { requesterId: c.ann.id } });
    await decideTicket(c.lead, t.id, "APPROVE");
    const s = (await storyOf(c.boss, { ticket: t.id }))!;
    expect(s.steps.map((x) => x.title)).toEqual(["Ann Able: opened a ticket", "Lou Lead: approved a ticket"]);
    expect(s.steps[0].rule).toMatch(/needs a manager's approval/);
  });

  it("another company's request, ticket or row isn't found, and an employee can't ask", async () => {
    const other = await company();
    const { id } = await ask(other, "Middly");
    const row = await other.db.auditLog.findFirstOrThrow({ where: { requestId: id } });
    expect(await storyOf(c.boss, { request: id })).toBeNull();
    expect(await storyOf(c.boss, { entry: row.id })).toBeNull();
    await expect(storyOf(c.lead, { request: id })).rejects.toThrow(/Only IT admins/);
  });

  it("says in a few words why someone has an app", () => {
    expect(whyHas("APPROVAL:abc")).toEqual({ text: "Approved request", request: "abc" });
    expect(whyHas("BIRTHRIGHT").text).toMatch(/department/);
    expect(whyHas("SEED").request).toBeUndefined();
  });
});

describe("search", () => {
  let s: Company;
  const find = async (p: Record<string, string>) => (await searchAudit(s.boss, readFilters(p), 1, 50)).rows.map((r) => r.detail);
  beforeAll(async () => {
    s = await company();
    await s.db.companySetup.create({ data: { timeZone: "Asia/Kolkata" } });
    const add = async (detail: string, more: Partial<AuditEntry> & { at?: string } = {}) => {
      const { at, ...rest } = more;
      const row = await writeAuditAlone(s.id, entry(s.boss, { detail, ...rest }));
      if (at) await s.db.auditLog.update({ where: { id: row.id }, data: { createdAt: new Date(at) } });
    };
    await add("late night", { at: "2026-03-01T18:29:00Z" }); // 1 March, 23:59 in India
    await add("next morning", { at: "2026-03-01T18:30:00Z" }); // 2 March, 00:00 in India
    await add("about ann", { subjectId: s.ann.id, at: "2026-04-01T00:00:00Z" });
    await add("lookup", { actorId: s.lead.id, action: "list_apps", at: "2026-04-02T00:00:00Z" });
    await add("by itself", { actorId: s.ann.id, action: "jml_move:schedule", outcome: "ERROR", at: "2026-04-03T00:00:00Z" });
    await add("denied", { actorId: s.lead.id, action: "deny_request", outcome: "DENIED", at: "2026-04-04T00:00:00Z" });
  });

  it("a day is a day at the company, and both days count", async () => {
    expect(await find({ from: "2026-03-01", to: "2026-03-01" })).toEqual(["late night"]);
    expect(await find({ from: "2026-03-02", to: "2026-03-01" })).toEqual(["next morning", "late night"]); // the wrong way round
  });
  it("finds what someone did and what was done to them", async () => {
    expect(await find({ person: s.ann.id })).toEqual(["by itself", "about ann"]);
    expect(await find({ q: "ann able" })).toEqual(["by itself", "about ann"]);
    expect(await find({ q: "morning" })).toEqual(["next morning"]);
  });
  it("finds a request by the app's name, though its text only says who it went to", async () => {
    const c = await company();
    await ask(c, "Middly");
    expect((await searchAudit(c.boss, readFilters({ q: "middly" }), 1, 50)).rows.map((r) => r.action)).toEqual(["request_access"]);
  });
  it("filters by kind and by result", async () => {
    expect(await find({ kind: "people" })).toHaveLength(4); // also "jml_move:schedule"
    expect(await find({ kind: "lookups" })).toEqual(["lookup"]);
    expect(await find({ kind: "changes" })).not.toContain("lookup");
    expect(await find({ result: "refused" })).toEqual(["denied"]);
    expect(await find({ result: "failed" })).toEqual(["by itself"]);
  });
  it("goes past the first hundred, and a page too far shows the last one", async () => {
    const all = await searchAudit(s.boss, NONE, 1, 4);
    const rest = await searchAudit(s.boss, NONE, 99, 4);
    expect([all.total, all.rows.length, rest.page, rest.rows.length]).toEqual([6, 4, 2, 2]);
  });
  it("odd filters are left out", () => {
    expect(readFilters({ kind: "constructor", result: "x", from: "2026-02-31", to: ["a"], q: "  hi " })).toEqual({ q: "hi", person: "", kind: "", result: "", from: "", to: "" });
    expect(toParams(readFilters({ q: "a&b", kind: "access" }))).toBe("q=a%26b&kind=access");
  });
  it("names the HR system and the app as the one who did it", () => {
    expect(doneBy({ action: "jml_leave:schedule", actor: { name: "Ann" } })).toBe("The app, by itself");
    expect(doneBy({ action: "jml_leave", actor: { name: "Ann" } })).toBe("Ann");
  });
});

describe("the file", () => {
  it("has every matching row, past one read, oldest first, and the download is recorded", async () => {
    const c = await company();
    await c.db.$transaction(async (tx) => { for (let i = 0; i < 805; i++) await writeAudit(tx, c.id, entry(c.boss, { detail: `row ${i}` })); }, { timeout: 60_000 });
    const file = await auditFile(c.boss, NONE);
    const text = await read(file.lines);
    expect(text.charCodeAt(0)).toBe(0xfeff); // so Excel reads names in any language
    const lines = text.trim().split("\r\n");
    expect(lines).toHaveLength(806);
    expect(lines[0]).toMatch(/^Number,Time \(UTC\),Exact time \(UTC\)/);
    expect(new Set(lines.slice(1).map((l) => l.split(",")[0])).size).toBe(805);
    expect(lines[1]).toContain("row 0");
    expect(lines[1]).toMatch(/,Yes$/);
    expect(await c.db.auditLog.findFirst({ where: { action: "audit_download" } })).toMatchObject({ actorId: c.boss.id, detail: "Downloaded 805 records from the audit log." });
  }, 30_000);

  it("keeps the order things happened in when many share one moment, also records from before they had a number", async () => {
    const c = await company();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      await c.db.$transaction(async (tx) => { for (let i = 0; i < 450; i++) await writeAudit(tx, c.id, entry(c.boss, { detail: `row ${i}.` })); }, { timeout: 60_000 });
      const old = Array.from({ length: 450 }, (_, i) => ({ actorId: c.boss.id, action: "person_edit", input: "{}", outcome: "SUCCESS", detail: `old ${i}.`, createdAt: new Date() }));
      // Records from before the numbering, which writeAudit() can't make.
      await c.db.auditLog.createMany({ data: old });
    } finally {
      vi.useRealTimers();
    }
    const lines = (await read((await auditFile(c.boss, NONE)).lines)).trim().split("\r\n").slice(1);
    expect(new Set(lines).size).toBe(900);
    expect(lines.filter((l) => l.includes("row ")).map((l) => Number(/row (\d+)\./.exec(l)![1]))).toEqual(Array.from({ length: 450 }, (_, i) => i));
    const newest = (await searchAudit(c.boss, { ...NONE, q: "row" }, 1, 5)).rows.map((r) => r.detail);
    expect(newest).toEqual([449, 448, 447, 446, 445].map((n) => `row ${n}.`));
  }, 30_000);

  it("can't run as a formula, and commas, quotes and new lines stay in their cell", () => {
    expect(cell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    for (const x of ["+1", "-1", "@x", "\t=1", " =1"]) expect(cell(x).replace(/^"/, "")).toMatch(/^'/);
    expect(cell('a "b", c\nd')).toBe('"a ""b"", c\nd"');
    expect(cell(-3)).toBe("-3");
    expect(cell(null)).toBe("");
  });

  it("never holds what someone typed to the agent", async () => {
    const c = await company();
    await runTool("search_docs", { query: "secret-question" }, { user: c.ann, by }).catch(() => {});
    await writeAuditAlone(c.id, entry(c.ann, { action: "search_docs", input: { query: "secret-question" } }));
    expect(await read((await auditFile(c.boss, NONE)).lines)).not.toContain("secret-question");
  });

  it("only goes to people who may open the page, and not to another website", async () => {
    const get = (headers = {}) => GET(new Request("http://localhost/audit/download?kind=access", { headers }));
    current = null;
    expect((await get()).status).toBe(401);
    current = c.lead;
    expect((await get()).status).toBe(403);
    current = c.boss;
    expect((await get({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    const ok = await get({ "sec-fetch-site": "same-origin" });
    expect(ok.headers.get("content-disposition")).toMatch(/attachment; filename="audit-log-\d{4}-\d\d-\d\d\.csv"/);
    expect(await ok.text()).toContain("Asked for an app");
    await expect(auditFile(c.lead, NONE)).rejects.toThrow(/Only IT admins/);
  });
});

describe("noticing changed records", () => {
  const filled = async (n = 5) => {
    const c = await company();
    for (let i = 0; i < n; i++) await writeAuditAlone(c.id, entry(c.boss, { detail: `row ${i}` }));
    return c;
  };
  const raw = allCompaniesDb.auditLog;
  const nth = (orgId: string, seq: number) => ({ orgId_seq: { orgId, seq } });

  it("a clean log is clean, and the numbers have no gaps when many write at once", async () => {
    const c = await filled(0);
    await Promise.all(Array.from({ length: 12 }, (_, i) => writeAuditAlone(c.id, entry(c.boss, { detail: `at once ${i}` }))));
    const check = await checkAudit(c.id);
    expect(check).toMatchObject({ checked: 12, changed: 0, missing: 0, odd: 0, counter: false });
    expect(isClean(check) && auditProblems(check)).toEqual([]);
    expect((await lastCheck(c.id))!.check).toEqual(check);
  });

  it.each([["detail", "nicer"], ["outcome", "DENIED"], ["action", "device_add"], ["input", "{\"a\":1}"], ["rule", "none"], ["requestId", "r"], ["ticketId", "t"], ["subjectId", "s"], ["model", "m"], ["promptVersion", "p"], ["conversationId", "c"], ["createdAt", new Date(0)], ["seal", null]])("a changed %s is noticed", async (field, value) => {
    const c = await filled();
    await raw.update({ where: nth(c.id, 3), data: { [field]: value } });
    expect(await checkAudit(c.id)).toMatchObject({ changed: 1, numbers: [3], missing: 0 });
  });

  it("someone else's name on a row is noticed", async () => {
    const c = await filled();
    await raw.update({ where: nth(c.id, 2), data: { actorId: c.ann.id } });
    expect((await checkAudit(c.id)).numbers).toEqual([2]);
  });

  it("a removed row is noticed: in the middle, the first, and the newest", async () => {
    for (const seq of [1, 3, 5]) {
      const c = await filled();
      await raw.delete({ where: nth(c.id, seq) });
      expect(await checkAudit(c.id)).toMatchObject({ missing: 1, numbers: [seq], changed: 0 });
    }
  });

  it("changing or removing the counter to hide it is noticed", async () => {
    const a = await filled();
    await raw.delete({ where: nth(a.id, 5) });
    await allCompaniesDb.auditHead.update({ where: { orgId: a.id }, data: { lastSeq: 4 } });
    expect((await checkAudit(a.id)).counter).toBe(true);

    const b = await filled();
    await allCompaniesDb.auditHead.delete({ where: { orgId: b.id } });
    expect((await checkAudit(b.id)).counter).toBe(true);
    await writeAuditAlone(b.id, entry(b.boss)); // the app goes on working
    expect((await checkAudit(b.id)).counter).toBe(true);

    const d = await filled();
    await allCompaniesDb.auditHead.delete({ where: { orgId: d.id } });
    await writeAuditAlone(d.id, entry(d.boss)); // written before any check
    expect(await checkAudit(d.id)).toMatchObject({ counter: true, checked: 6, missing: 0 });
  });

  it("rows from before are counted, so adding or removing one is noticed", async () => {
    const c = await company();
    const old = (detail: string) => c.db.auditLog.create({ data: { actorId: c.boss.id, action: "person_edit", input: "{}", outcome: "SUCCESS", detail } });
    const first = await old("one");
    await old("two");
    await writeAuditAlone(c.id, entry(c.boss));
    expect(await checkAudit(c.id)).toMatchObject({ old: 2, odd: 0, checked: 1 });
    const fake = await old("fake");
    expect(auditProblems(await checkAudit(c.id))).toEqual(["1 record without a number was added."]);
    await c.db.auditLog.deleteMany({ where: { id: { in: [first.id, fake.id] } } });
    expect(auditProblems(await checkAudit(c.id))).toEqual(["1 older record is missing."]);
  });

  it("a row copied from another place in the log doesn't pass", async () => {
    const c = await filled();
    const two = await raw.findUniqueOrThrow({ where: nth(c.id, 2) });
    await raw.update({ where: nth(c.id, 4), data: { detail: two.detail, seal: two.seal, createdAt: two.createdAt } });
    expect((await checkAudit(c.id)).numbers).toEqual([4]);
  });

  it("a new secret isn't called tampering, but those rows can't be vouched for", async () => {
    const c = await filled();
    vi.stubEnv("AUTH_SECRET", "another-secret-another-secret-another");
    try {
      await writeAuditAlone(c.id, entry(c.boss));
      const check = await checkAudit(c.id);
      expect(check).toMatchObject({ otherKey: 5, checked: 1, changed: 0, counter: false });
    } finally { vi.unstubAllEnvs(); }
  });

  it("tells the admins once, and again only for something new", async () => {
    const c = await filled();
    const org = c.boss.org;
    const told = () => c.db.notification.count();
    await watchAudit(org);
    expect(await told()).toBe(0);
    await raw.delete({ where: nth(c.id, 2) });
    await watchAudit(org);
    expect(await told()).toBe(2); // both IT admins, not the manager or the employee
    await watchAudit(org);
    expect(await told()).toBe(2);
    await raw.update({ where: nth(c.id, 4), data: { detail: "x!" } });
    await watchAudit(org);
    expect(await told()).toBe(4);
  });

  it("no record, no action: when the row can't be saved, the change isn't either", async () => {
    const c = await filled();
    await raw.create({ data: { orgId: c.id, actorId: c.boss.id, action: "person_edit", input: "{}", outcome: "SUCCESS", seq: 6 } }); // takes the next number
    await expect(change(c.boss, "person_edit", {}, { notAllowed: null, clash: "" }, async (tx) => { await tx.employee.update({ where: { id: c.ann.id }, data: { title: "Changed" } }); return "ok"; })).rejects.toThrow();
    expect((await c.db.employee.findUniqueOrThrow({ where: { id: c.ann.id } })).title).toBe("T");
  });
});
