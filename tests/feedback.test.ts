import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { getConversation, saveAgentTurn, saveUserMessage, startConversation, toChatItems } from "@/lib/chat/conversations";
import { DAY_MS } from "@/lib/days";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { canRate, feedbackList, feedbackToReviewCount, feedbackTotals, giveFeedback, questionOf, reviewFeedback, type ReviewOutcome } from "@/lib/feedback";
import { openTicket, reopenTicket, ticketsToDo, workTicket } from "@/lib/tickets";
import type { ToolStep } from "@/lib/agent/agent";

// Stage 8. Each test has a company of its own.

let db: ReturnType<typeof dbFor>, meera: CurrentUser, sam: CurrentUser, priya: CurrentUser, arjun: CurrentUser, owner: CurrentUser;
const mine: string[] = [];

async function person(name: string, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.employee.create({ data: { id, email: `${id}@eight.test`, name, title: "Tester", location: "MAIN", role: "EMPLOYEE", departmentId: "MKT", ...over } });
  return (await loadUser({ id }))!;
}
beforeEach(async () => {
  const org = { id: randomUUID(), name: "Eight Ltd" };
  mine.push(org.id);
  await allCompaniesDb.organization.create({ data: org });
  db = dbFor(org.id);
  await db.office.create({ data: { id: "MAIN", name: "Main" } });
  await db.department.createMany({ data: [{ id: "IT", name: "IT" }, { id: "MKT", name: "Marketing" }] });
  meera = await person("Meera Iyer", { role: "IT_ADMIN", departmentId: "IT" });
  sam = await person("Sam Lee", { role: "IT_ADMIN", departmentId: "IT" });
  owner = await person("Olga Owner", { role: "MANAGER", orgAdmin: true });
  priya = await person("Priya Shah");
  arjun = await person("Arjun Mehta");
});
afterAll(async () => {
  const { wipe } = await import("../prisma/seed-globex");
  for (const id of mine) { await wipe(id); await dbFor(id).article.deleteMany(); await allCompaniesDb.organization.delete({ where: { id } }); }
});

const searched = (message: string): ToolStep => ({ tool: "search_docs", input: {}, result: { outcome: "SUCCESS", message } });
const pause = () => new Promise((r) => setTimeout(r, 3)); // so saved times differ
async function ask(who: CurrentUser, question: string, answer: string, steps: ToolStep[] = [], conversationId?: string) {
  const chat = conversationId ?? (await startConversation(who, question)).id;
  await pause(); await saveUserMessage(who, chat, question);
  await pause(); const id = await saveAgentTurn(who, chat, steps, answer);
  return { id, chat };
}
const bad = (who: CurrentUser, id: string, comment = "Old network name", reason = "WRONG") => giveFeedback(who, { about: "ANSWER", id, vote: "BAD", reason, comment });
const badTicket = (who: CurrentUser, id: string) => giveFeedback(who, { about: "TICKET", id, vote: "BAD", reason: "NOT_FIXED" });
const notes = async (who: CurrentUser) => (await db.notification.findMany({ where: { employeeId: who.id }, orderBy: { createdAt: "asc" } })).map((n) => n.text);
const first = async () => (await feedbackList(meera, false)).rows[0];
async function review(who: CurrentUser, outcome: ReviewOutcome, reply?: string) {
  const f = await first();
  return reviewFeedback(who, { id: f.id, seen: f.votedAt.toISOString(), outcome, reply });
}
async function closedTicket(over: Partial<Parameters<typeof openTicket>[1]> = {}, by = meera) {
  const t = await openTicket(db, { title: "VPN drops", description: "x", category: "NETWORK", priority: "HIGH", requesterId: priya.id, ...over });
  expect((await workTicket(by, t.id, "DONE")).ok).toBe(true);
  return db.ticket.findUniqueOrThrow({ where: { id: t.id } });
}

describe("rating an answer", () => {
  it("is saved, shown again in the chat, replaced and taken back", async () => {
    const { id, chat } = await ask(priya, "Wi-Fi?", "Use Office.");
    const shown = async () => toChatItems((await getConversation(priya, chat))!.messages)[1];
    expect(await shown()).toMatchObject({ id, vote: null });
    await giveFeedback(priya, { about: "ANSWER", id, vote: "GOOD" });
    expect(await shown()).toMatchObject({ vote: "GOOD" });
    expect(await bad(priya, id)).toMatchObject({ ok: true });
    expect(await shown()).toMatchObject({ vote: "BAD" });
    await giveFeedback(priya, { about: "ANSWER", id, vote: "GOOD" });
    expect(await db.feedback.findMany()).toMatchObject([{ vote: "GOOD", reason: null, comment: null }]); // one row, and the complaint is gone
    await giveFeedback(priya, { about: "ANSWER", id, vote: null });
    expect(await db.feedback.count()).toBe(0);
  });

  it("only works on answers in your own chats", async () => {
    const { id, chat } = await ask(priya, "Wi-Fi?", "Use Office.");
    expect((await bad(arjun, id)).ok).toBe(false);
    expect((await bad(meera, id)).ok).toBe(false); // not even IT
    const question = (await getConversation(priya, chat))!.messages[0];
    expect((await bad(priya, question.id)).ok).toBe(false); // a question isn't an answer
    expect(await db.feedback.count()).toBe(0);
    await bad(priya, id);
    expect((await giveFeedback(arjun, { about: "ANSWER", id, vote: null })).ok).toBe(false);
    expect(await db.feedback.count()).toBe(1);
  });

  it("needs a known reason, and words for 'something else'", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    for (const [comment, reason] of [["x", ""], ["x", "NOT_FIXED"], ["x", "toString"], ["  ", "OTHER"], ["x".repeat(501), "WRONG"]]) expect((await bad(priya, id, comment, reason)).ok).toBe(false);
    expect((await bad(priya, id, "", "WRONG")).ok).toBe(true);
    expect((await bad(priya, id, "a\u202Eb\u0000", "WRONG")).ok).toBe(true);
    expect((await first()).comment).toBe("ab"); // no hidden characters
  });

  it("two clicks at once make one vote", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    expect((await Promise.all([1, 2, 3].map(() => bad(priya, id)))).every((r) => r.ok)).toBe(true);
    expect(await db.feedback.count()).toBe(1);
  });
});

describe("what IT sees", () => {
  it("one question, its answer and the articles it read; nothing else from the chat", async () => {
    await db.article.createMany({ data: [{ slug: "wifi", title: "Office Wi-Fi", body: "x", roles: "all" }, { slug: "old", title: "Old article", body: "x", roles: "all" }] });
    const { chat } = await ask(priya, "SECRET ONE", "Reply one", [searched("Found in: Old article")]);
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.", [searched("Found in: Office Wi-Fi; Deleted article")], chat);
    await ask(priya, "SECRET TWO", "Reply two", [], chat);
    expect((await feedbackList(meera, false)).total).toBe(0); // nothing before a vote
    await bad(priya, id);
    const f = await first();
    expect(f.asked).toMatchObject({ question: "Wi-Fi?", searched: true, articles: [{ title: "Office Wi-Fi" }] });
    expect(f.message?.content).toBe("Use Office.");
    expect(JSON.stringify(await feedbackList(meera, false))).not.toMatch(/SECRET|Reply (one|two)|Old article/);
    expect(await questionOf(meera, f.id)).toBe("Wi-Fi?");
  });

  it("a good vote is only a number", async () => {
    const { id } = await ask(priya, "SECRET", "Fine.");
    await giveFeedback(priya, { about: "ANSWER", id, vote: "GOOD" });
    expect((await feedbackList(meera, false)).rows).toEqual([]);
    expect((await feedbackList(meera, true)).rows).toEqual([]);
    expect(await questionOf(meera, (await db.feedback.findFirstOrThrow()).id)).toBeNull();
    expect(await feedbackTotals(meera, new Date(0))).toEqual({ answers: { good: 1, all: 1 }, tickets: { good: 0, all: 0 } });
  });

  it("nobody outside IT, not even a company admin, and no other company", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    await bad(priya, id);
    const f = await first();
    const nora = (await loadUser({ orgId: "globex", email: "nora.olsen@globex.test" }))!;
    for (const who of [priya, owner]) {
      await expect(feedbackList(who, false)).rejects.toThrow(/Only IT/);
      await expect(feedbackTotals(who, new Date(0))).rejects.toThrow(/Only IT/);
      await expect(questionOf(who, f.id)).rejects.toThrow(/Only IT/);
      expect((await review(who, "FIXED")).ok).toBe(false);
    }
    expect((await feedbackList(nora, false)).rows.map((r) => r.id)).not.toContain(f.id);
    expect(await questionOf(nora, f.id)).toBeNull();
    expect((await review(nora, "FIXED")).ok).toBe(false);
    expect((await bad(nora, id)).ok).toBe(false);
    expect(await feedbackToReviewCount(meera)).toBe(1);
  });

  it("the period counts by when they voted", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    await giveFeedback(priya, { about: "ANSWER", id, vote: "GOOD" }, new Date(Date.now() - 40 * DAY_MS));
    expect((await feedbackTotals(meera, new Date(Date.now() - 30 * DAY_MS))).answers.all).toBe(0);
  });
});

describe("IT deals with it", () => {
  it("fixed: it moves to Done, the person hears it, and it's in the audit log", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    await bad(priya, id);
    expect((await review(meera, "FIXED", "The name changed")).ok).toBe(true);
    expect(await feedbackToReviewCount(meera)).toBe(0);
    expect((await feedbackList(meera, true)).rows).toMatchObject([{ outcome: "FIXED", reviewedBy: { name: "Meera Iyer" } }]);
    expect(await notes(priya)).toEqual(["IT worked on the answer to “Wi-Fi?”. You can ask again. Meera Iyer wrote: The name changed"]);
    expect(await db.auditLog.count({ where: { action: "review_feedback", outcome: "SUCCESS", actorId: meera.id } })).toBe(1);
  });

  it("nothing to change: silent, unless IT writes a reply", async () => {
    const a = await ask(priya, "One?", "1"), b = await ask(priya, "Two?", "2");
    await bad(priya, a.id);
    await review(meera, "NO_CHANGE");
    expect(await notes(priya)).toEqual([]);
    await bad(priya, b.id);
    await review(meera, "NO_CHANGE", "This is company policy");
    expect((await notes(priya)).join()).toContain("This is company policy");
  });

  it("only once, and not if the person changed or took back their vote meanwhile", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    await bad(priya, id);
    const old = await first();
    const with_ = (who: CurrentUser) => reviewFeedback(who, { id: old.id, seen: old.votedAt.toISOString(), outcome: "FIXED" });
    await pause(); await bad(priya, id, "Something new");
    expect((await with_(meera)).message).toMatch(/changed this a moment ago/);
    expect((await review(meera, "FIXED")).ok).toBe(true);
    expect((await with_(sam)).message).toMatch(/already dealt with/);
    await pause(); await bad(priya, id, "Still wrong"); // a new complaint comes back to the list
    expect(await first()).toMatchObject({ comment: "Still wrong", outcome: null, reviewedById: null });
    await giveFeedback(priya, { about: "ANSWER", id, vote: null });
    expect((await with_(meera)).message).toMatch(/taken back/);
  });

  it("an answer can't be reopened, and a ticket isn't 'fixed' here", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    await bad(priya, id);
    expect((await review(meera, "REOPENED")).ok).toBe(false);
    await review(meera, "FIXED");
    await badTicket(priya, (await closedTicket()).id);
    expect((await review(meera, "FIXED")).ok).toBe(false);
  });
});

describe("rating a ticket", () => {
  it("only your own, once IT has closed it, for 30 days", async () => {
    const open = await openTicket(db, { title: "a", description: "x", category: "OTHER", priority: "LOW", requesterId: priya.id });
    expect((await badTicket(priya, open.id)).ok).toBe(false);
    const t = await closedTicket();
    expect((await notes(priya)).join()).toContain("Did it help?");
    expect((await badTicket(arjun, t.id)).ok).toBe(false);
    expect((await badTicket(meera, t.id)).ok).toBe(false); // the person who did the work can't
    expect((await giveFeedback(priya, { about: "TICKET", id: t.id, vote: "GOOD" })).ok).toBe(true);
    expect((await giveFeedback(priya, { about: "TICKET", id: t.id, vote: "GOOD" }, new Date(Date.now() + 31 * DAY_MS))).ok).toBe(false);
    expect((await feedbackTotals(meera, new Date(0))).tickets).toEqual({ good: 1, all: 1 });
  });

  it("not one that was cancelled or refused by the manager, nor one you closed yourself", async () => {
    const base = { status: "CLOSED", closedAs: null, resolvedAt: new Date(), assigneeId: "it", requesterId: "me" };
    expect(canRate(base)).toBe(true);
    expect(canRate({ ...base, closedAs: "DENIED_BY_IT" })).toBe(true);
    for (const over of [{ closedAs: "NOT_NEEDED" }, { closedAs: "DENIED_BY_MANAGER" }, { assigneeId: "me" }, { status: "OPEN" }, { resolvedAt: null }]) expect(canRate({ ...base, ...over })).toBe(false);
    const own = await closedTicket({ requesterId: meera.id });
    expect((await badTicket(meera, own.id)).message).toMatch(/worked on it yourself/);
  });

  it("still broken: IT opens it again with a new time limit, and it can be rated again later", async () => {
    const t = await closedTicket({ neededBy: new Date("2026-01-05") });
    await db.ticket.update({ where: { id: t.id }, data: { clockFrom: new Date("2026-01-01"), dueAt: new Date("2026-01-05"), pausedMins: 60, pausedAll: 60 } });
    await badTicket(priya, t.id);
    expect((await review(sam, "REOPENED", "Sorry, looking again")).message).toMatch(/open again/);
    const again = (await ticketsToDo(meera)).find((x) => x.id === t.id)!;
    expect(again).toMatchObject({ status: "OPEN", closedAs: null, resolvedAt: null, neededBy: null, pausedMins: 0, pausedAll: 0 });
    expect(+again.dueAt!).toBeGreaterThan(Date.now());
    expect((await notes(priya)).at(-1)).toContain("opened your ticket");
    expect((await badTicket(priya, t.id)).ok).toBe(false); // it's open
    expect(await db.$transaction((tx) => reopenTicket(tx, t.id))).toMatch(/isn't closed by IT/);
    await workTicket(meera, t.id, "DONE");
    expect((await giveFeedback(priya, { about: "TICKET", id: t.id, vote: "GOOD" })).ok).toBe(true);
    expect(await db.feedback.count()).toBe(1);
  });

  it("isn't opened again for a leaver, or an install without access or already open", async () => {
    await db.app.create({ data: { id: "figma", name: "Figma", risk: "MEDIUM", allStaff: true, needsInstall: true, description: "x" } });
    const install = { installAppId: "figma", title: "Install Figma" };
    const grant = () => db.grant.create({ data: { employeeId: priya.id, appId: "figma", source: "x" } });
    await grant();
    const t = await closedTicket(install);
    await badTicket(priya, t.id);
    await db.grant.deleteMany();
    expect((await review(meera, "REOPENED")).message).toMatch(/no longer has access/);
    await grant();
    const other = await openTicket(db, { title: "x", description: "x", category: "SOFTWARE", priority: "LOW", requesterId: priya.id, installAppId: "figma" });
    expect((await review(meera, "REOPENED")).message).toMatch(/already open/);
    await db.ticket.delete({ where: { id: other.id } });
    await db.employee.update({ where: { id: priya.id }, data: { active: false } });
    expect((await review(meera, "REOPENED")).message).toMatch(/doesn't work here/);
    expect((await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("CLOSED");
    const before = (await notes(priya)).length;
    expect((await review(meera, "NO_CHANGE", "Bye")).ok).toBe(true); // still tidied up, without a message to a leaver
    expect((await notes(priya)).length).toBe(before);
  });
});

describe("the database itself", () => {
  it("refuses feedback about nothing, about two things, or about another company's answer", async () => {
    const { id } = await ask(priya, "Wi-Fi?", "Use Office.");
    const t = await closedTicket();
    const row = { employeeId: priya.id, vote: "BAD" };
    await expect(db.feedback.create({ data: row })).rejects.toThrow();
    await expect(db.feedback.create({ data: { ...row, messageId: id, ticketId: t.id } })).rejects.toThrow();
    const theirs = await dbFor("globex").message.findFirstOrThrow();
    await expect(db.feedback.create({ data: { ...row, messageId: theirs.id } })).rejects.toThrow();
  });
});
