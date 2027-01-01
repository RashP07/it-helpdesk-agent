// Stage 13: going through an article's checks one at a time, and handing over to IT with what was tried.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatCompletion } from "openai/resources/chat/completions";

const queue: ChatCompletion["choices"][number]["message"][] = [];
const sent: { role: string; content: string }[][] = [];
let session: unknown = null;
vi.mock("@/lib/auth/current-user", () => ({ getCurrentUser: async () => session }));
vi.mock("@/lib/llm", async (orig) => ({
  ...(await orig<typeof import("@/lib/llm")>()),
  embeddingModelName: () => "fix-embed",
  embed: async (texts: string[]) => ({ vectors: texts.map(() => [1, 1]), costUsd: 0 }),
  complete: vi.fn(async ({ messages }: { messages: { role: string; content: string }[] }) => {
    sent.push([...messages]);
    const message = queue.shift();
    if (!message) throw new Error("fake model: nothing queued");
    return { response: { choices: [{ index: 0, finish_reason: "stop", logprobs: null, message }] } as unknown as ChatCompletion, usage: { promptTokens: 1, completionTokens: 1, costUsd: 0 } };
  }),
}));

import { POST, type CheckAnswered } from "@/app/api/chat/route";
import { runAgent } from "@/lib/agent/agent";
import { runTool } from "@/lib/agent/run-tool";
import { analytics, fixEnd, problems } from "@/lib/analytics";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";
import { checksOf } from "@/lib/docs/parse";
import { answerFix, fixNote, FIX_DAYS, openFix, startFix } from "@/lib/fixes";
import type { Answer } from "@/lib/fix-words";
import { checkChatLimit } from "@/lib/rate-limit";
import { ACME, db } from "./acme";

const BODY = "Intro text.\n\n## Keeps dropping\n- Open a website.\n- Use a **hotspot**.\n- Restart the laptop.\n\n## Rules\nNo list here.";
const G = { article: "Test VPN", section: "Keeps dropping", problem: "VPN keeps dropping", details: "At a hotel", category: "NETWORK" as const };
let priya: CurrentUser, rahul: CurrentUser, meera: CurrentUser, globexPriya: CurrentUser;
const ids: string[] = [];
beforeAll(async () => {
  const user = async (orgId: string, n: string) => (await loadUser({ orgId, email: `${n}@${orgId}.test` }))!;
  [priya, rahul, meera, globexPriya] = [await user(ACME, "priya.sharma"), await user(ACME, "rahul.verma"), await user(ACME, "meera.iyer"), await user("globex", "priya.sharma")];
  ids.push((await db.article.create({ data: { slug: "test-vpn", title: "Test VPN", body: BODY, roles: "all" } })).id);
  ids.push((await db.article.create({ data: { slug: "test-secret", title: "Test runbook", body: "- Secret one.\n- Secret two.", roles: "IT_ADMIN" } })).id);
});
afterAll(async () => { await db.article.deleteMany({ where: { id: { in: ids } } }); });

const newChat = async (who = priya) => (await dbFor(who.org.id).conversation.create({ data: { employeeId: who.id, title: "t" } })).id;
const fixOf = (conversationId: string) => db.fix.findFirstOrThrow({ where: { conversationId }, orderBy: { createdAt: "desc" } });
let chat: string;
beforeEach(async () => { chat = await newChat(); session = priya; queue.length = sent.length = 0; });
const say = (check: number, a: Answer) => answerFix(priya, chat, check, a);

describe("checks in an article", () => {
  it("takes each line of a list, with the lines under it, and keeps the text above", () => {
    expect(checksOf("Save your work first.\n- One **bold**\n  more\n- Two\n\nAfter that.")).toEqual(["Save your work first.\nOne bold\nmore", "Two\nAfter that."]);
  });
  it("keeps numbered steps together, and finds none in plain text", () => {
    expect(checksOf("1. Open\n2. Click")).toEqual(["1. Open\n2. Click"]);
    expect(checksOf("- Do this:\n  1. Open\n  2. Click\n- Then that")).toEqual(["Do this:\n1. Open\n2. Click", "Then that"]);
    expect(checksOf("Call the desk - they help.\n1. Only one")).toEqual([]);
    expect(checksOf("")).toEqual([]);
  });
  it("loses nothing in a very long list", () => {
    const c = checksOf(Array.from({ length: 30 }, (_, i) => `- Thing ${i}`).join("\n"));
    expect(c).toHaveLength(12);
    expect(c.join("\n").match(/Thing/g)).toHaveLength(30);
  });
});

describe("going through them", () => {
  it("shows one at a time, word for word, and ends when it works", async () => {
    expect((await startFix(priya, chat, G))!.show).toBe("Check 1 of 3: Open a website.\n\nDid that fix it?");
    expect((await say(1, "NOT_FIXED")).show).toBe("Check 2 of 3: Use a hotspot.\n\nDid that fix it?");
    expect(await say(2, "FIXED")).toMatchObject({ ok: true });
    expect(await fixOf(chat)).toMatchObject({ status: "FIXED", ticketId: null });
    expect(await openFix({ user: priya, conversationId: chat })).toBeNull();
    expect((await say(2, "FIXED")).ok).toBe(false);
  });
  it("sends it to IT with what was tried, what couldn't be done and what wasn't tried", async () => {
    await startFix(priya, chat, { ...G, cantWork: true });
    await say(1, "NOT_FIXED"); await say(2, "CANT_DO");
    const r = await say(3, "SEND_TO_IT");
    const f = await fixOf(chat);
    const t = await db.ticket.findUniqueOrThrow({ where: { id: f.ticketId! } });
    expect(r.message).toContain(`Ticket #${t.number} opened`);
    expect(t).toMatchObject({ title: "VPN keeps dropping", requesterId: priya.id, status: "OPEN", category: "NETWORK", priority: "HIGH" });
    expect(t.description).toBe("At a hotel\n\nFrom the help article “Test VPN: Keeps dropping”.\nTried, didn't help:\n- Open a website.\nCouldn't do:\n- Use a hotspot.\nNot tried:\n- Restart the laptop.");
    expect(t.dueAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { ticketId: t.id, action: "create_ticket" } })).toBe(1);
  });
  it("asks before telling IT when nothing helped", async () => {
    await startFix(priya, chat, G);
    for (const i of [1, 2]) await say(i, "NOT_FIXED");
    const tickets = await db.ticket.count();
    expect((await say(3, "NOT_FIXED")).show).toMatch(/Shall I send it to IT/);
    expect(await openFix({ user: priya, conversationId: chat })).toEqual({ check: 4, of: 3 });
    expect((await say(4, "NOT_FIXED")).ok).toBe(false);
    expect((await say(4, "STOP")).message).toMatch(/haven't told IT/);
    expect(await db.ticket.count()).toBe(tickets);
  });
  it("two clicks at once count as one, and open one ticket", async () => {
    await startFix(priya, chat, G);
    expect((await Promise.all([say(1, "NOT_FIXED"), say(1, "NOT_FIXED")])).filter((r) => r.ok)).toHaveLength(1);
    expect((await fixOf(chat)).at).toBe(1);
    const tickets = await db.ticket.count();
    expect((await Promise.all([say(2, "SEND_TO_IT"), say(2, "SEND_TO_IT")])).filter((r) => r.ok)).toHaveLength(1);
    expect(await db.ticket.count()).toBe(tickets + 1);
  });
  it("starting the same one again goes on from where they were; another one replaces it", async () => {
    await startFix(priya, chat, G); await say(1, "NOT_FIXED");
    expect((await startFix(priya, chat, G))!.show).toMatch(/^Check 2 of 3/);
    await db.article.update({ where: { id: ids[0] }, data: { body: `${BODY}\n- New rule.` } });
    await startFix(priya, chat, { ...G, section: "Rules" });
    await db.article.update({ where: { id: ids[0] }, data: { body: BODY } });
    expect(await db.fix.count({ where: { conversationId: chat, status: "OPEN" } })).toBe(1);
    expect((await fixOf(chat)).section).toBe("Rules");
  });
  it("keeps its checks when the article changes or goes halfway", async () => {
    await startFix(priya, chat, G);
    await db.article.update({ where: { id: ids[0] }, data: { body: "## Keeps dropping\n- Something else." } });
    expect((await say(1, "NOT_FIXED")).show).toMatch(/Use a hotspot/);
    await db.article.update({ where: { id: ids[0] }, data: { body: BODY } });
  });
  it("is forgotten after a week", async () => {
    await startFix(priya, chat, G, new Date(Date.now() - FIX_DAYS * 864e5 - 1000));
    expect(await openFix({ user: priya, conversationId: chat })).toBeNull();
    expect((await say(1, "FIXED")).ok).toBe(false);
  });
});

describe("who may see and do what", () => {
  it("doesn't start from an article the person may not read, or one without a list", async () => {
    const secret = { ...G, article: "Test runbook", section: "Overview" };
    expect(await startFix(priya, chat, secret)).toBeNull();
    expect(await startFix(rahul, await newChat(rahul), secret)).toBeNull();
    expect((await startFix(meera, await newChat(meera), secret))!.show).toMatch(/Secret one/);
    expect(await startFix(priya, chat, { ...G, section: "Rules" })).toBeNull();
    expect(await startFix(globexPriya, await newChat(globexPriya), G)).toBeNull();
    const r = await runTool("start_fix", secret, { user: priya, by: { conversationId: chat } });
    expect(r.outcome).toBe("ERROR");
    expect(JSON.stringify(r)).not.toMatch(/Secret/);
  });
  it("nobody else can answer or see it, in the same company or another", async () => {
    await startFix(priya, chat, G);
    for (const other of [rahul, meera, globexPriya]) {
      expect(await openFix({ user: other, conversationId: chat })).toBeNull();
      expect((await answerFix(other, chat, 1, "SEND_TO_IT")).ok).toBe(false);
      session = other;
      expect((await POST(press(1, "SEND_TO_IT"))).status).toBe(404);
    }
    expect((await fixOf(chat)).status).toBe("OPEN");
  });
  it("can't change anything after reading other people's requests", async () => {
    const budget = { calls: 0, changes: 0, readOthersText: true, locked: true };
    await startFix(priya, chat, G);
    expect((await runTool("answer_fix_step", { check: 1, answer: "SEND_TO_IT" }, { user: priya, budget, by: { conversationId: chat } })).outcome).toBe("DENIED_BY_POLICY");
  });
});

const press = (check: number, answer: string, conversationId = chat) => new Request("http://x/api/chat", { method: "POST", body: JSON.stringify({ conversationId, check, answer }) });
describe("the buttons", () => {
  it("use no AI, are saved in the chat, and don't count towards the limit", async () => {
    await startFix(priya, chat, G);
    const before = await checkChatLimit(priya);
    const r = (await (await POST(press(1, "NOT_FIXED"))).json()) as CheckAnswered;
    expect(r.reply).toMatch(/Check 2 of 3: Use a hotspot/);
    expect(r.fix).toEqual({ check: 2, of: 3 });
    expect(sent).toHaveLength(0);
    expect(await checkChatLimit(priya)).toEqual(before);
    const rows = await db.message.findMany({ where: { conversationId: chat }, orderBy: { createdAt: "asc" } });
    expect(rows.map((m) => [m.role, m.button])).toEqual([["user", true], ["tool", false], ["assistant", true]]);
    expect(rows[0].content).toBe("Still not working");
    const log = await db.auditLog.findFirst({ where: { action: "answer_fix_step", conversationId: chat } });
    expect(log).toMatchObject({ actorId: priya.id, model: null, outcome: "SUCCESS" });
  });
  it("an old button saves nothing and shows where they are", async () => {
    await startFix(priya, chat, G); await say(1, "NOT_FIXED");
    const r = (await (await POST(press(1, "FIXED"))).json()) as CheckAnswered;
    expect(r).toMatchObject({ savedId: null, step: null, fix: { check: 2, of: 3 } });
    expect(await db.message.count({ where: { conversationId: chat } })).toBe(0);
  });
  it("need a sign-in, and only known answers", async () => {
    expect((await POST(press(1, "DROP"))).status).toBe(400);
    session = null;
    expect((await POST(press(1, "FIXED"))).status).toBe(401);
  });
});

describe("the agent", () => {
  const text = (content: string) => ({ role: "assistant" as const, content, refusal: null });
  const call = (name: string, args: unknown) => ({ role: "assistant" as const, content: null, refusal: null, tool_calls: [{ id: "c1", type: "function" as const, function: { name, arguments: JSON.stringify(args) } }] });
  const run = (content: string) => runAgent(priya, [{ role: "user", content }], { conversationId: chat });

  it("gives the check in the app's words, without asking the model to write it", async () => {
    queue.push(call("start_fix", G));
    const r = await run("My VPN keeps dropping");
    expect(r.reply).toMatch(/Check 1 of 3: Open a website\.\n\nDid that fix it\?$/);
    expect(r.usage.calls).toBe(1);
  });
  it("is told where they are, and a typed answer moves it on", async () => {
    await startFix(priya, chat, G);
    queue.push(call("answer_fix_step", { check: 1, answer: "NOT_FIXED" }));
    expect((await run("nope")).reply).toMatch(/Check 2 of 3/);
    expect(sent[0].at(-1)).toMatchObject({ role: "system", content: expect.stringContaining("check 1 of 3") });
  });
  it("answers the other half of a message too, with the check under it", async () => {
    queue.push(call("start_fix", G), text("Yes, you have Slack."));
    const r = await run("My VPN keeps dropping. Also, do I have Slack? And can you help?");
    expect(r.reply).toBe("Yes, you have Slack.\n\nCheck 1 of 3: Open a website.\n\nDid that fix it?");
  });
  it("gets another try after a wrong number, and the person sees no error", async () => {
    await startFix(priya, chat, G);
    queue.push(call("answer_fix_step", { check: 2, answer: "NOT_FIXED" }), call("answer_fix_step", { check: 1, answer: "NOT_FIXED" }));
    expect((await run("nope")).reply).toBe("Thanks for trying that.\n\nCheck 2 of 3: Use a hotspot.\n\nDid that fix it?");
  });
  it("adds what was tried to a ticket opened the usual way, and ends the fix", async () => {
    await startFix(priya, chat, G); await say(1, "NOT_FIXED");
    const ticket = { type: "PROBLEM", title: "VPN drops", description: "Keeps dropping", category: "NETWORK" };
    await runTool("create_ticket", { ...ticket, title: "Mouse broken" }, { user: priya, by: { conversationId: chat } });
    expect((await fixOf(chat)).status).toBe("OPEN"); // about something else
    await runTool("create_ticket", { ...ticket, for_guided_fix: true }, { user: priya, by: { conversationId: chat } });
    const f = await fixOf(chat);
    expect(f.status).toBe("TICKET");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: f.ticketId! } })).description).toMatch(/^Keeps dropping\n\nFrom the help article[\s\S]*Tried, didn't help:\n- Open a website\./);
  });
  it("gets no note when nothing is going on", async () => {
    expect(await fixNote({ user: priya, conversationId: chat })).toBeNull();
  });
});

describe("Analytics", () => {
  const at = (h: number) => new Date(Date.UTC(2027, 0, 1, h));
  const one = (status: string, from: number, more = {}) => ({ employeeId: "a", article: "V", section: "S", status, createdAt: at(from), lastAt: at(from + 1), ...more });
  it("counts a fix only if the person said so and didn't need IT within a day", () => {
    expect(fixEnd(one("FIXED", 0), [])).toBe("FIXED");
    expect(fixEnd(one("FIXED", 0), [at(25)])).toBe("TICKET");
    expect(fixEnd(one("FIXED", 0), [at(26)])).toBe("FIXED");
    expect(fixEnd(one("OPEN", 0), [])).toBe("OPEN");
    expect(fixEnd(one("STOPPED", 0), [at(3)])).toBe("TICKET");
    expect(fixEnd(one("TICKET", 0), [])).toBe("TICKET");
  });
  it("counts the same problem again within a day once", () => {
    expect(problems([one("FIXED", 0), one("OPEN", 5)]).map((t) => t.status)).toEqual(["OPEN"]);
    expect(problems([one("FIXED", 0), one("OPEN", 5, { employeeId: "b" }), one("FIXED", 30)])).toHaveLength(3);
  });
  it("adds up on the page", async () => {
    const before = (await analytics(meera, 7)).now.fixes;
    const arjun = (await loadUser({ orgId: ACME, email: "arjun.mehta@acme.test" }))!;
    const c = await newChat(arjun);
    await startFix(arjun, c, G); await answerFix(arjun, c, 1, "FIXED");
    const after = (await analytics(meera, 7)).now.fixes;
    expect(after).toEqual({ ...before, FIXED: before.FIXED + 1, all: before.all + 1 });
  });
});
