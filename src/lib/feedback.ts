// What people think of the agent's answers and of how their tickets went, and what IT does about the bad ones.
//
//   Chats are private. IT sees one question and its answer only when the person marks it as bad, and the
//   screen tells them so first. A good vote is only counted.
//   One vote for each answer or ticket. Voting again replaces it, and IT looks at a new bad vote again.
//   Comments never reach the AI model.
//
// Votes aren't in the audit log (nothing in the company changed). What IT does with them is.

import { DAY_MS } from "@/lib/days";
import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import type { SavedStep } from "@/lib/chat/conversations";
import { dbFor, isUniqueClash, type OrgDb, type Prisma } from "@/lib/db";
import { MAX_COMMENT, REASONS, type About } from "@/lib/feedback-reasons";
import { notify } from "@/lib/notify";
import { canOpenPage } from "@/lib/permissions";
import { label, lines } from "@/lib/text";
import { ANSWERED_BY_IT } from "@/lib/ticket-clock";
import { reopenTicket } from "@/lib/tickets";

/** A ticket can be rated for this long after it's closed. */
export const RATE_DAYS = 30;

export type Vote = { about: About; id: string; vote: "GOOD" | "BAD" | null; reason?: string; comment?: string };

/** Saves, replaces or (with null) takes back someone's vote. Only on their own answers and tickets. */
export async function giveFeedback(user: CurrentUser, { about, id, vote, reason, comment }: Vote, now = new Date()): Promise<Result> {
  const db = dbFor(user.org.id);
  const no = (message: string): Result => ({ ok: false, message });
  if (about === "ANSWER") {
    if (!(await db.message.count({ where: { id, role: "assistant", conversation: { employeeId: user.id } } }))) return no("That answer isn't in your chats.");
  } else {
    const t = await db.ticket.findFirst({ where: { id, requesterId: user.id } });
    if (!t) return no("That ticket isn't yours.");
    if (!canRate(t, now)) return no(`Ticket #${t.number} can't be rated${t.assigneeId === user.id ? ", because you worked on it yourself" : " now"}.`);
  }
  const which = about === "ANSWER" ? { messageId: id } : { ticketId: id };
  if (!vote) {
    await db.feedback.deleteMany({ where: which });
    return { ok: true, message: "Your feedback is removed." };
  }

  let said: { reason: string | null; comment: string | null } = { reason: null, comment: null };
  if (vote === "BAD") {
    const text = lines(comment ?? "");
    if (!reason || !Object.hasOwn(REASONS[about], reason)) return no("Please choose what went wrong.");
    if (reason === "OTHER" && text.length < 3) return no("Please say what went wrong.");
    if (text.length > MAX_COMMENT) return no(`Keep it under ${MAX_COMMENT} characters.`);
    said = { reason, comment: text || null };
  }
  const data = { vote, ...said, votedAt: now, outcome: null, reply: null, reviewedAt: null, reviewedById: null };
  const save = async () => {
    if ((await db.feedback.updateMany({ where: which, data })).count === 0) await db.feedback.create({ data: { ...which, employeeId: user.id, ...data } });
  };
  try {
    await save();
  } catch (err) {
    if (!isUniqueClash(err)) throw err;
    await save(); // two clicks at once: the row is there now
  }
  return { ok: true, message: vote === "GOOD" ? "Thanks for telling us." : "Thanks. IT will look at it." };
}

type Rated = { status: string; closedAs: string | null; resolvedAt: Date | null; assigneeId: string | null; requesterId: string };
/** Closed by IT, not long ago, and not by the person themselves. */
export function canRate(t: Rated, now = new Date()) {
  return ANSWERED_BY_IT.status.in.includes(t.status) && (!t.closedAs || ["DENIED_BY_IT", "NOT_DONE"].includes(t.closedAs))
    && !!t.resolvedAt && +now - +t.resolvedAt < RATE_DAYS * DAY_MS && t.assigneeId !== t.requesterId;
}

// ---------------------------------------------------------------- IT's side

const TO_REVIEW = { vote: "BAD", reviewedAt: null };
const withDetails = {
  employee: { select: { name: true, active: true } },
  reviewedBy: { select: { name: true } },
  message: true,
  ticket: { include: { assignee: { select: { name: true } } } },
} satisfies Prisma.FeedbackInclude;

export const feedbackToReviewCount = (user: CurrentUser) => dbFor(user.org.id).feedback.count({ where: TO_REVIEW });

function itOnly(user: CurrentUser) {
  if (!canOpenPage(user, "feedback")) throw new Error("Only IT admins can read feedback.");
  return dbFor(user.org.id);
}

/** Bad votes nobody has looked at (oldest first), or the ones that are done (newest first). */
export async function feedbackList(user: CurrentUser, done: boolean, { skip = 0, take = 50 } = {}) {
  const db = itOnly(user);
  const where = done ? { vote: "BAD", reviewedAt: { not: null } } : TO_REVIEW;
  const [total, rows] = await Promise.all([
    db.feedback.count({ where }),
    db.feedback.findMany({ where, include: withDetails, orderBy: [done ? { reviewedAt: "desc" } : { votedAt: "asc" }, { id: "asc" }], skip, take }),
  ]);
  return { total, rows: await Promise.all(rows.map(async (f) => ({ ...f, asked: f.message && (await asked(db, f.message)) }))) };
}
export type FeedbackRow = Awaited<ReturnType<typeof feedbackList>>["rows"][number];

/** The question a bad answer belongs to, for someone writing an article about it. */
export async function questionOf(user: CurrentUser, feedbackId: string) {
  const db = itOnly(user);
  const f = await db.feedback.findFirst({ where: { id: feedbackId, vote: "BAD" }, include: { message: true } });
  return f?.message ? (await asked(db, f.message)).question : null;
}

/** The question before an answer, and the articles the agent found for it. Nothing else from the chat. */
async function asked(db: OrgDb, answer: { conversationId: string; createdAt: Date }) {
  const before = { conversationId: answer.conversationId, createdAt: { lte: answer.createdAt } };
  const question = await db.message.findFirst({ where: { ...before, role: "user" }, orderBy: { createdAt: "desc" } });
  const steps = question ? await db.message.findMany({ where: { ...before, role: "tool", createdAt: { gte: question.createdAt, lte: answer.createdAt } }, orderBy: { createdAt: "asc" } }) : [];
  const found = steps.map((s) => JSON.parse(s.content) as SavedStep).filter((s) => s.tool === "search_docs");
  const titles = [...new Set(found.flatMap((s) => (s.message.startsWith(FOUND) ? s.message.slice(FOUND.length).split("; ") : [])))];
  const articles = titles.length ? await db.article.findMany({ where: { title: { in: titles } }, select: { id: true, title: true }, orderBy: { title: "asc" } }) : [];
  return { question: question?.content ?? null, searched: found.length > 0, articles };
}
const FOUND = "Found in: ";

/** How many good and bad votes since then. */
export async function feedbackTotals(user: CurrentUser, since: Date) {
  const db = itOnly(user);
  const count = (about: About, vote: string) => db.feedback.count({ where: { vote, votedAt: { gte: since }, ...(about === "ANSWER" ? { messageId: { not: null } } : { ticketId: { not: null } }) } });
  const [good, bad, tGood, tBad] = await Promise.all([count("ANSWER", "GOOD"), count("ANSWER", "BAD"), count("TICKET", "GOOD"), count("TICKET", "BAD")]);
  return { answers: { good, all: good + bad }, tickets: { good: tGood, all: tGood + tBad } };
}

export type ReviewOutcome = "FIXED" | "REOPENED" | "NO_CHANGE";
/** IT has dealt with a bad vote. `seen` is the vote they were looking at, in case it changed since. */
export type Review = { id: string; outcome: ReviewOutcome; reply?: string; seen: string };

export const reviewFeedback = (actor: CurrentUser, { id, outcome, reply, seen }: Review): Promise<Result> =>
  change(actor, "review_feedback", { feedbackId: id, outcome }, { notAllowed: canOpenPage(actor, "feedback") ? null : "Only IT admins can review feedback." }, async (tx) => {
    const f = await tx.feedback.findUnique({ where: { id }, include: { employee: true, message: true, ticket: true } });
    if (!f || f.vote !== "BAD") return refuse("This feedback was taken back.");
    if (f.reviewedAt) return refuse("Someone in IT has already dealt with this. Refresh to see it.");
    if (f.votedAt.toISOString() !== seen) return refuse(`${f.employee.name} changed this a moment ago. Refresh to read it.`);
    if (outcome !== "NO_CHANGE" && (outcome === "FIXED") !== !!f.message) return refuse("That doesn't fit this feedback.");
    const text = lines(reply ?? "");
    if (text.length > MAX_COMMENT) return refuse(`Keep the reply under ${MAX_COMMENT} characters.`);
    if (outcome === "REOPENED") {
      const problem = await reopenTicket(tx, f.ticketId!);
      if (problem) return refuse(problem);
    }
    const { count } = await tx.feedback.updateMany({ where: { id, reviewedAt: null, votedAt: f.votedAt }, data: { outcome, reply: text || null, reviewedAt: new Date(), reviewedById: actor.id } });
    if (count !== 1) return refuse("Someone else changed this a moment ago. Refresh to see it.");

    const about = f.ticket ? `ticket #${f.ticket.number} (${f.ticket.title})` : `the answer to “${label((await asked(tx as OrgDb, f.message!)).question ?? "your question", 60)}”`;
    const said = text ? ` ${actor.name} wrote: ${text}` : "";
    const news = { FIXED: `IT worked on ${about}. You can ask again.`, REOPENED: `IT opened your ${about} again.`, NO_CHANGE: `IT read your feedback on ${about}.` }[outcome];
    // Nothing changed and nothing to say: no message.
    if (f.employee.active && f.employeeId !== actor.id && (outcome !== "NO_CHANGE" || said)) await notify(tx, f.employeeId, news + said);
    const message = { FIXED: "Marked as fixed.", REOPENED: `Ticket #${f.ticket?.number} is open again, with a new time limit.`, NO_CHANGE: "Marked as read." }[outcome];
    return { message, about: { subjectId: f.employeeId, ticketId: f.ticketId, requestId: f.ticket?.approvalId } };
  });
