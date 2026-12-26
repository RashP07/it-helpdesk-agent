// Stage 11: the numbers IT sees. They must match the real tickets and chats, and never show a name or a chat.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatCompletion } from "openai/resources/chat/completions";

let price: number | null = 0.002;
vi.mock("@/lib/llm", async (orig) => ({
  ...(await orig<typeof import("@/lib/llm")>()),
  complete: vi.fn(async () => ({
    response: { choices: [{ index: 0, finish_reason: "stop", logprobs: null, message: { role: "assistant", content: "Hello!", refusal: null } }] } as unknown as ChatCompletion,
    usage: { promptTokens: 10, completionTokens: 5, costUsd: price },
  })),
  embed: vi.fn(async (texts: string[]) => ({ vectors: texts.map(() => [1, 0]), promptTokens: 4, costUsd: 0.0005 })),
}));

import { topOf } from "@/app/(app)/analytics/tickets-chart";
import { runAgent } from "@/lib/agent/agent";
import { analytics, endOf, middle, sayUsd, spread, type ChatDay } from "@/lib/analytics";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { saveArticle } from "@/lib/docs/articles";
import { NOT_FOUND, searchDocs } from "@/lib/docs/search";
import { periodStart, readPeriod } from "@/lib/period";
import { timeReport } from "@/lib/tickets";
import { wipe } from "../prisma/seed-globex";

const at = (s: string) => new Date(s);
const NOW = at("2027-03-17T12:00:00Z"); // a Wednesday

type Company = { id: string; db: ReturnType<typeof dbFor>; boss: CurrentUser; admin: CurrentUser; ann: CurrentUser; ben: CurrentUser };
const made: string[] = [];
afterAll(async () => {
  for (const id of made) { await wipe(id); await allCompaniesDb.organization.delete({ where: { id } }); }
}, 60_000);
async function company(timeZone = "UTC", createdAt = at("2025-01-01T00:00:00Z")): Promise<Company> {
  const id = `stats-${randomUUID().slice(0, 8)}`;
  await allCompaniesDb.organization.create({ data: { id, name: id, createdAt } });
  made.push(id);
  const db = dbFor(id);
  await db.department.create({ data: { id: "IT", name: "IT" } });
  await db.office.create({ data: { id: "MAIN", name: "Main" } });
  await db.companySetup.create({ data: { timeZone } });
  const add = (key: string, role: string, orgAdmin = false) => db.employee.create({ data: { id: `${id}-${key}`, email: `${key}@${id}.test`, name: `Secretname ${key}`, title: "T", role, orgAdmin, location: "MAIN", departmentId: "IT" } });
  await add("boss", "IT_ADMIN"); await add("admin", "EMPLOYEE", true); await add("ann", "EMPLOYEE"); await add("ben", "EMPLOYEE");
  const user = async (key: string) => (await loadUser({ id: `${id}-${key}` }))!;
  return { id, db, boss: await user("boss"), admin: await user("admin"), ann: await user("ann"), ben: await user("ben") };
}

let number = 1;
type T = { category?: string; status?: string; resolvedAt?: Date; dueAt?: Date; clockFrom?: Date; closedAs?: string; pausedMins?: number; pausedAt?: Date };
const ticket = (c: Company, who: CurrentUser, createdAt: Date, more: T = {}) =>
  c.db.ticket.create({ data: { number: number++, title: "Secrettitle", description: "x", category: "OTHER", priority: "MEDIUM", requesterId: who.id, createdAt, ...(more.resolvedAt ? { status: "CLOSED" } : {}), ...more } });

const FOUND_VPN = { tool: "search_docs", outcome: "SUCCESS", message: "Found in: VPN guide; Wi-Fi guide" };
const NONE = { tool: "search_docs", outcome: "SUCCESS", message: NOT_FOUND };
/** Q = a question, A = an answer, or a tool step. A minute apart. */
async function chat(c: Company, who: CurrentUser, from: Date, parts: ("Q" | "A" | object)[], conversationId?: string) {
  const id = conversationId ?? (await c.db.conversation.create({ data: { employeeId: who.id, title: "Secretchat" } })).id;
  let last = "";
  for (const [i, p] of parts.entries()) {
    const role = p === "Q" ? "user" : p === "A" ? "assistant" : "tool";
    last = (await c.db.message.create({ data: { conversationId: id, role, content: typeof p === "string" ? "Secretwords" : JSON.stringify(p), createdAt: new Date(+from + i * 60_000) } })).id;
  }
  return { id, last };
}

describe("what became of a chat", () => {
  const base: ChatDay = { employeeId: "a", first: at("2027-03-01T10:00:00Z"), last: at("2027-03-01T10:05:00Z"), steps: [], unanswered: false, bad: false };
  const step = (outcome: string, message = "x") => ({ tool: "request_access", outcome, message }) as ChatDay["steps"][number];
  it("picks one result for each chat", () => {
    expect(endOf(base, [])).toBe("TALK");
    expect(endOf({ ...base, steps: [step("SUCCESS")] }, [])).toBe("ALONE");
    expect(endOf({ ...base, steps: [step("DENIED_BY_POLICY")] }, [])).toBe("ALONE"); // "no, that's the rule" needs nobody from IT
    expect(endOf({ ...base, steps: [step("PENDING_APPROVAL"), step("SUCCESS")] }, [])).toBe("APPROVAL");
    expect(endOf({ ...base, steps: [step("SUCCESS"), step("ERROR")] }, [])).toBe("NO_HELP");
    expect(endOf({ ...base, steps: [step("ERROR"), step("SUCCESS")] }, [])).toBe("ALONE"); // the second try worked
    expect(endOf({ ...base, steps: [step("SUCCESS", NOT_FOUND)] }, [])).toBe("NO_HELP");
    expect(endOf({ ...base, steps: [step("SUCCESS")], bad: true }, [])).toBe("NO_HELP");
    expect(endOf({ ...base, unanswered: true }, [])).toBe("NO_HELP");
  });
  it("isn't solved if they opened a ticket within a day, but an older or much later ticket doesn't matter", () => {
    const c = { ...base, steps: [step("SUCCESS")] };
    expect(endOf(c, [at("2027-03-02T10:05:00Z")])).toBe("TICKET");
    expect(endOf(c, [at("2027-03-02T10:06:00Z")])).toBe("ALONE");
    expect(endOf(c, [at("2027-03-01T09:59:00Z")])).toBe("ALONE");
    expect(endOf(c, [at("2027-03-01T10:00:00Z")])).toBe("TICKET");
  });
});

describe("small sums", () => {
  it("the middle one", () => {
    expect([middle([]), middle([5]), middle([9, 1, 5]), middle([1, 100, 3, 6])]).toEqual([null, 5, 5, 5]);
  });
  it("dollars", () => {
    expect([0, 0.00001, 0.0031, 0.5, 1234.5].map(sayUsd)).toEqual(["$0", "less than $0.0001", "$0.0031", "$0.50", "$1,234.50"]);
  });
  it("the top of the chart is round, high enough and halves", () => {
    for (let n = 0; n < 2500; n++) { const t = topOf(n); expect(t >= n && Number.isInteger(t / 2)).toBe(true); }
    expect([0, 3, 7, 9, 12, 41].map(topOf)).toEqual([2, 4, 8, 10, 20, 60]);
  });
  it("an unknown period is 30 days", () => {
    expect([readPeriod("7"), readPeriod("8"), readPeriod(undefined), readPeriod(["7", "30"])]).toEqual([7, 30, 30, 30]);
  });
  it.each(["UTC", "Asia/Kolkata", "America/New_York"])("the columns cover the whole period once, with no gap (%s)", (zone) => {
    for (const days of [7, 30, 90, 365] as const) {
      const { day, at: from } = periodStart(zone, days, NOW);
      const every = Array.from({ length: Math.ceil((+NOW - +from) / 36e5) }, (_, i) => new Date(+from + i * 36e5)); // one each hour, across the clock change
      const steps = spread(zone, day, days, every, []);
      expect(steps[0].from).toEqual(day);
      expect(steps.at(-1)!.to.toISOString().slice(0, 10)).toBe("2027-03-17");
      steps.slice(1).forEach((s, i) => expect(+s.from - +steps[i].to).toBe(864e5));
      expect(steps.reduce((n, s) => n + s.opened, 0)).toBe(every.length);
      expect(steps.length).toBe({ 7: 7, 30: 30, 90: 13, 365: 13 }[days]);
    }
  });
});

describe("the page's numbers", () => {
  let c: Company;
  beforeAll(async () => {
    c = await company();
    // Tickets: 3 opened in the last 7 days, 1 in the 7 before, 1 long ago.
    await ticket(c, c.ann, at("2027-03-15T09:00:00Z"), { category: "NETWORK", clockFrom: at("2027-03-15T09:00:00Z"), dueAt: at("2027-03-15T13:00:00Z"), resolvedAt: at("2027-03-15T12:00:00Z"), pausedMins: 60 }); // 2 h, on time
    await ticket(c, c.ann, at("2027-03-12T09:00:00Z"), { category: "NETWORK", clockFrom: at("2027-03-12T16:00:00Z"), dueAt: at("2027-03-15T10:00:00Z"), resolvedAt: at("2027-03-15T14:00:00Z") }); // over a weekend: 1 h + 5 h, late
    await ticket(c, c.boss, at("2027-03-16T09:00:00Z"), { category: "HARDWARE", status: "OPEN", dueAt: at("2027-03-17T10:00:00Z") }); // late now
    await ticket(c, c.boss, at("2027-03-05T09:00:00Z"), { status: "OPEN", dueAt: at("2027-03-08T10:00:00Z"), pausedAt: at("2027-03-05T10:00:00Z") }); // on hold: not late
    await ticket(c, c.boss, at("2026-10-01T09:00:00Z"), { resolvedAt: at("2027-03-16T09:00:00Z") }); // from before time limits
    for (const closedAs of ["DENIED_BY_MANAGER", "NOT_NEEDED"]) await ticket(c, c.boss, at("2026-10-01T09:00:00Z"), { resolvedAt: at("2027-03-16T09:00:00Z"), closedAs }); // not IT's work
    // Chats
    await chat(c, c.ben, at("2027-03-16T10:00:00Z"), ["Q", FOUND_VPN, "A"]); // alone
    await chat(c, c.ben, at("2027-03-13T10:00:00Z"), ["Q", FOUND_VPN, FOUND_VPN, "A"]); // alone, counts the article once
    await chat(c, c.ben, at("2027-03-13T11:00:00Z"), ["Q", "A"]); // talk
    await chat(c, c.ben, at("2027-03-13T12:00:00Z"), ["Q", NONE, "A"]); // nothing found
    await chat(c, c.ben, at("2027-03-13T13:00:00Z"), ["Q"]); // no answer
    await chat(c, c.ben, at("2027-03-13T14:00:00Z"), ["Q", { tool: "request_access", outcome: "PENDING_APPROVAL", message: "Sent" }, "A"]);
    await chat(c, c.ann, at("2027-03-14T12:00:00Z"), ["Q", FOUND_VPN, "A"]); // gave up and opened a ticket the next morning
    const bad = await chat(c, c.ben, at("2027-03-14T15:00:00Z"), ["Q", FOUND_VPN, "A"]);
    await c.db.feedback.create({ data: { employeeId: c.ben.id, messageId: bad.last, vote: "BAD", reason: "WRONG" } });
    await chat(c, c.ben, at("2027-03-08T10:00:00Z"), ["Q", FOUND_VPN, "A"]); // the 7 days before
  });

  it("counts chats by what became of them", async () => {
    const a = await analytics(c.boss, 7, NOW);
    expect(a.now.chats).toEqual({ ALONE: 2, APPROVAL: 1, TICKET: 1, NO_HELP: 3, TALK: 1, all: 7 });
    expect(a.before!.chats).toMatchObject({ ALONE: 1, all: 1 });
    expect(a.notFound).toBe(1);
    expect(a.articles).toEqual([{ name: "VPN guide", count: 4, id: null }, { name: "Wi-Fi guide", count: 4, id: null }]);
  });

  it("counts tickets, and agrees with the late report", async () => {
    for (const days of [7, 30, 90, 365] as const) {
      const a = await analytics(c.boss, days, NOW);
      const report = await timeReport(c.boss, periodStart("UTC", days, NOW).at, NOW);
      expect(a.now.withLimit).toBe(report.finished.length);
      expect(a.now.onTime).toBe(report.finished.filter((t) => !t.late).length);
      expect(a.lateNow).toBe(report.lateNow.length);
      expect(a.steps.reduce((n, s) => n + s.opened, 0)).toBe(a.now.opened);
      expect(a.steps.reduce((n, s) => n + s.finished, 0)).toBe(a.now.finished);
      expect(a.kinds.reduce((n, k) => n + k.count, 0)).toBe(a.now.opened);
    }
    const a = await analytics(c.boss, 7, NOW);
    expect(a.now).toMatchObject({ opened: 3, finished: 3, withLimit: 2, onTime: 1, timed: 2, usualMins: 240 }); // the middle of 2 h and 6 h
    expect(a).toMatchObject({ open: 2, lateNow: 1 });
    expect(a.before).toMatchObject({ opened: 1, finished: 0, usualMins: null });
    expect(a.kinds).toEqual([{ kind: "NETWORK", count: 2 }, { kind: "HARDWARE", count: 1 }]);
  });

  it("gives back no names, titles or chat text", async () => {
    expect(JSON.stringify(await analytics(c.boss, 365, NOW))).not.toMatch(/secret/i);
  });

  it("is for IT admins and company admins only, and only their own company", async () => {
    await expect(analytics(c.ann, 7, NOW)).rejects.toThrow(/Only IT admins/);
    expect((await analytics(c.admin, 7, NOW)).now.opened).toBe(3);
    const other = await company();
    const a = await analytics(other.boss, 365, NOW);
    expect(a).toMatchObject({ open: 0, kinds: [], articles: [], apps: [], notFound: 0, ai: { any: false, total: 0, perAnswer: null } });
    expect(a.now).toMatchObject({ opened: 0, finished: 0, usualMins: null, chats: { all: 0 } });
  });

  it("compares with the period before only if the company was here for all of it", async () => {
    const young = await company("UTC", at("2027-03-05T00:00:00Z"));
    expect((await analytics(young.boss, 7, NOW)).before).toBeNull();
    const old = await company("UTC", at("2027-03-04T00:00:00Z"));
    expect((await analytics(old.boss, 7, NOW)).before).not.toBeNull();
  });
});

describe("days", () => {
  it("begin at midnight where the company is", async () => {
    const c = await company("Asia/Kolkata"); // 7 days from 11 March, 00:00 there = 10 March, 18:30 UTC
    await ticket(c, c.ann, at("2027-03-10T18:29:00Z"));
    await ticket(c, c.ann, at("2027-03-10T18:31:00Z"));
    const a = await analytics(c.boss, 7, NOW);
    expect([a.now.opened, a.before!.opened, a.steps[0].opened]).toEqual([1, 1, 1]);
  });
  it("a long chat counts once a day, and an answer after midnight belongs to no new chat", async () => {
    const c = await company();
    const { id } = await chat(c, c.ann, at("2027-03-15T10:00:00Z"), ["Q", FOUND_VPN, "A", "Q", FOUND_VPN, "A"]);
    await chat(c, c.ann, at("2027-03-16T10:00:00Z"), ["Q", FOUND_VPN, "A"], id);
    await chat(c, c.ben, at("2027-03-15T23:59:30Z"), ["Q", "A"]);
    const { chats } = (await analytics(c.boss, 7, NOW)).now;
    expect(chats).toMatchObject({ ALONE: 2, NO_HELP: 1, all: 3 });
  });
});

describe("apps", () => {
  it("counts requests someone decides and ones given at once, not starter apps", async () => {
    const c = await company();
    for (const [id, name] of [["a", "Appy"], ["b", "Bappy"], ["c", "Cappy"]]) await c.db.app.create({ data: { id, name, description: name, risk: "LOW" } });
    const when = at("2027-03-15T10:00:00Z");
    for (const who of [c.ann, c.ben]) await c.db.approval.create({ data: { requesterId: who.id, approverId: c.boss.id, appId: "b", reason: "x", createdAt: when, status: "DENIED" } });
    await c.db.grant.create({ data: { employeeId: c.ann.id, appId: "a", source: "AUTO_APPROVED", grantedAt: when } });
    await c.db.grant.create({ data: { employeeId: c.ann.id, appId: "c", source: "BIRTHRIGHT", grantedAt: when } });
    expect((await analytics(c.boss, 7, NOW)).apps).toEqual([{ name: "Bappy", count: 2 }, { name: "Appy", count: 1 }]);
  });
});

describe("the cost of the AI", () => {
  it("is saved for each call: answering, searching and preparing an article", async () => {
    const c = await company();
    await runAgent(c.ann, [{ role: "user", content: "hi" }]);
    const id = (await saveArticle(c.boss, { id: null, title: "Printer guide", body: "Turn the printer off and on again.", roles: "all", seen: null })).id;
    expect(id).toBeTruthy();
    await searchDocs("printer", c.ann);
    const rows = await c.db.aiUse.findMany({ orderBy: { at: "asc" } });
    expect(rows.map((r) => [r.kind, r.costUsd, r.promptTokens])).toEqual([["CHAT", 0.002, 10], ["ARTICLE", 0.0005, 4], ["SEARCH", 0.0005, 4]]);
    await c.db.docChunk.deleteMany(); await c.db.article.deleteMany();
  });
  it("a missing price is kept as missing, not as free", async () => {
    const c = await company();
    price = null;
    const r = await runAgent(c.ann, [{ role: "user", content: "hi" }]).finally(() => { price = 0.002; });
    expect(r.usage.costUsd).toBe(0);
    expect((await analytics(c.boss, 7)).ai).toMatchObject({ any: true, noPrice: 1, total: 0 });
  });
  it("the person still gets the answer if the cost can't be saved", async () => {
    const c = await company();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runAgent({ ...c.ann, org: { ...c.ann.org, id: "no-such-company" } }, [{ role: "user", content: "hi" }]);
    expect(r.reply).toBe("Hello!");
    expect(quiet).toHaveBeenCalledWith("[ai-use] couldn't save the cost:", expect.anything());
    quiet.mockRestore();
  });
  it("adds up the period, and leaves out answers from before it was counted", async () => {
    const c = await company();
    await chat(c, c.ann, at("2027-03-12T10:00:00Z"), ["Q", "A"]); // before the first saved cost
    const use = (when: string, kind: string, costUsd: number) => c.db.aiUse.create({ data: { kind, model: "m", costUsd, at: at(when) } });
    await use("2027-03-14T10:00:00Z", "CHAT", 0.03);
    await use("2027-03-14T10:00:01Z", "SEARCH", 0.01);
    await use("2027-03-15T10:00:00Z", "ARTICLE", 0.5);
    await chat(c, c.ann, at("2027-03-14T10:01:00Z"), ["Q", "A", "Q", "A"]);
    const { ai } = await analytics(c.boss, 7, NOW);
    expect(ai.total).toBeCloseTo(0.54);
    expect(ai.perAnswer).toBeCloseTo(0.02); // 2 answers; the article isn't part of answering
    expect(ai).toMatchObject({ uncounted: 1, articles: 0.5, since: at("2027-03-14T10:00:00Z") });
  });
});
