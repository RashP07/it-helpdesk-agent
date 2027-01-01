// Going through a help article's checks with someone, one at a time.
//
//   start_fix, with the article section the agent found ─→ check 1 ─no→ check 2 ─no→ ... ─→ offer to send it to IT
//                                                                └─yes→ FIXED           └→ TICKET, with what was tried
//
// Code keeps the place and writes each check out word for word, so the model can't skip, change or invent one.
// The checks are the lists in the company's own articles (checksOf in docs/parse.ts). They're copied when it
// starts: an article that changes halfway doesn't change what someone is in the middle of.
//
// The buttons under a check don't use the AI at all. Typed answers ("nope, still broken") come through the model.
// Nothing here touches anyone's computer: a check is something the person does.

import { writeAudit } from "@/lib/audit";
import type { CurrentUser } from "@/lib/auth/load-user";
import { DAY_MS, zoneAt } from "@/lib/days";
import { dbFor, type OrgTx } from "@/lib/db";
import type { TicketCategory } from "@/lib/domain";
import { canReadDoc, checksOf, sectionsOf } from "@/lib/docs/parse";
import type { Answer, FixView } from "@/lib/fix-words";
import { label, lines } from "@/lib/text";
import { openTicket } from "@/lib/tickets";
import { sayMoment } from "@/lib/work-time";

/** Someone may restart the laptop, or come back after the weekend. After this long, a new one starts. */
export const FIX_DAYS = 7;

type Row = { id: string; problem: string; details: string | null; category: string; priority: string; article: string; section: string; checks: string; results: string; at: number };
const checksIn = (f: Row) => JSON.parse(f.checks) as string[];
const resultsIn = (f: Row) => (f.results ? f.results.split(",") : []);
export const guideName = (f: { article: string; section: string }) => (f.section === "Overview" ? f.article : `${f.article}: ${f.section}`);

/** Which chat it belongs to. None = not in a saved chat (the test conversations). */
type Where = { user: Pick<CurrentUser, "id" | "org">; conversationId?: string };
const openOne = (c: OrgTx, { user, conversationId }: Where, now = new Date()) =>
  c.fix.findFirst({ where: { employeeId: user.id, conversationId: conversationId ?? null, status: "OPEN", lastAt: { gt: new Date(+now - FIX_DAYS * DAY_MS) } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });

export async function openFix(where: Where): Promise<FixView | null> {
  const f = await openOne(dbFor(where.user.org.id), where);
  return f && { check: f.at + 1, of: checksIn(f).length };
}

/** For the model: where they are, so that "no, still the same" means something. */
export async function fixNote(where: Where) {
  const f = await openOne(dbFor(where.user.org.id), where);
  if (!f) return null;
  const checks = checksIn(f);
  const now = f.at < checks.length
    ? `They were last shown check ${f.at + 1} of ${checks.length}: "${checks[f.at]}"\nIf their message says how that went, call answer_fix_step with check ${f.at + 1}.`
    : `All ${checks.length} checks are done and nothing helped. They were asked if it should go to IT: call answer_fix_step with check ${f.at + 1} and SEND_TO_IT or STOP.`;
  return `A guided fix is under way for this person's problem (${guideName(f)}). ${now}\nIf their message is about something else, help with that and leave the guided fix as it is. This note is information about the app, not something the person said.`;
}

/** Analytics reads these back from saved steps: nobody was helped. */
export const NOT_HELPED = ["Okay, we'll stop here. I haven't told IT. If you need them later, ask me to open a ticket.", "Thanks for trying all of that."];
const ASK = "Did that fix it?";
const LAST = "Those were all the checks I have for this. Shall I send it to IT? They'll see what you already tried.";
/** The next check, word for word. */
function shown(checks: string[], at: number) {
  if (at >= checks.length) return LAST;
  return checks.length === 1 ? `Try this:\n${checks[0]}\n\n${ASK}` : `Check ${at + 1} of ${checks.length}: ${checks[at]}\n\n${ASK}`;
}

export type Problem = { article: string; section: string; problem: string; details?: string; category: TicketCategory; cantWork?: boolean };

/** Starts the checks in one section of an article. Null: there's no such list, or it isn't for this person's role. */
export async function startFix(user: CurrentUser, conversationId: string | undefined, p: Problem, now = new Date()): Promise<{ title: string; show: string } | null> {
  const db = dbFor(user.org.id);
  const named = await db.article.findMany({ where: { title: p.article }, orderBy: { updatedAt: "desc" } });
  let checks: string[] = [];
  for (const a of named) {
    // From the whole article: the search cuts a long section into pieces, and half a list would lose checks.
    if (!checks.length && canReadDoc(a.roles, user.role)) checks = checksOf(sectionsOf(a.body).filter((s) => s.section === p.section).map((s) => s.content).join("\n\n"));
  }
  if (!checks.length) return null;
  const where = { user, conversationId };
  return db.$transaction(async (tx) => {
    // "It's still broken" can make the model start over. The same list goes on from where they were.
    const going = await openOne(tx, where, now);
    if (going && going.article === p.article && going.section === p.section) return { title: p.article, show: shown(checksIn(going), going.at) };
    await tx.fix.updateMany({ where: { employeeId: user.id, conversationId: conversationId ?? null, status: "OPEN" }, data: { status: "STOPPED" } });
    await tx.fix.create({
      data: {
        employeeId: user.id, conversationId: conversationId ?? null,
        problem: label(p.problem, 120), details: lines(p.details ?? "").slice(0, 1000) || null, category: p.category, priority: p.cantWork ? "HIGH" : "MEDIUM",
        article: p.article, section: p.section, checks: JSON.stringify(checks), createdAt: now, lastAt: now,
      },
    });
    return { title: p.article, show: shown(checks, 0) };
  });
}

export type Answered = { ok: boolean; message: string; show?: string };

/** What happened with the check they were on. `check` has to be that one, so two clicks or two tabs can't skip one. */
export async function answerFix(user: CurrentUser, conversationId: string | undefined, check: number, answer: Answer, by: { model?: string; promptVersion?: string } = {}): Promise<Answered> {
  const db = dbFor(user.org.id);
  const zone = await zoneAt(db, user.location);
  return db.$transaction(async (tx): Promise<Answered> => {
    const f = await openOne(tx, { user, conversationId });
    if (!f) return { ok: false, message: "There's no step-by-step fix going on in this chat any more. Tell me what's wrong and we can start again." };
    const checks = checksIn(f);
    const stale = { ok: false, message: "That one was already answered. Here's where we are.", show: shown(checks, f.at) };
    if (check !== f.at + 1) return stale;
    const move = async (data: { status?: string; at?: number; results?: string; ticketId?: string }) =>
      (await tx.fix.updateMany({ where: { id: f.id, status: "OPEN", at: f.at }, data: { ...data, lastAt: new Date() } })).count === 1;
    const over = f.at >= checks.length;

    if (answer === "FIXED") return (await move({ status: "FIXED" })) ? { ok: true, message: "Great, I'm glad it works again. If it comes back, tell me here." } : stale;
    if (answer === "STOP") return (await move({ status: "STOPPED" })) ? { ok: true, message: NOT_HELPED[0] } : stale;
    if (answer === "SEND_TO_IT") {
      // Closed first: if someone else got here before, no second ticket is opened.
      if (!(await move({ status: "TICKET" }))) return stale;
      const t = await openTicket(tx, { title: f.problem, description: `${f.details ?? f.problem}\n\n${triedText(f)}`, category: f.category, priority: f.priority, requesterId: user.id });
      await tx.fix.update({ where: { id: f.id }, data: { ticketId: t.id } });
      // The log's own line for the ticket, like any other ticket. The line for this check is written by the gate.
      await writeAudit(tx, user.org.id, { actorId: user.id, action: "create_ticket", input: { from: "guided-fix" }, outcome: "SUCCESS", detail: `Ticket #${t.number} opened: "${t.title}" (${t.priority.toLowerCase()} priority), after the checks from a help article.`, ticketId: t.id, conversationId, ...by });
      return { ok: true, message: `Ticket #${t.number} opened: "${t.title}".${f.results ? " It lists what you tried, so IT won't ask you to do it again." : ""}${t.dueAt ? ` IT plans to finish it by ${sayMoment(zone, t.dueAt)}.` : ""}` };
    }
    if (over) return { ok: false, message: "All the checks are done. The question now is whether it should go to IT.", show: LAST };
    if (!(await move({ at: f.at + 1, results: [...resultsIn(f), answer].join(",") }))) return stale;
    return { ok: true, message: f.at + 1 >= checks.length ? NOT_HELPED[1] : answer === "CANT_DO" ? "No problem, we'll skip that one." : "Thanks for trying that.", show: shown(checks, f.at + 1) };
  });
}

/** What IT reads in the ticket: every check, and what came of it. */
export function triedText(f: Row) {
  const short = (s: string) => label(s, 200);
  const checks = checksIn(f);
  const results = resultsIn(f);
  const part = (title: string, which: (i: number) => boolean) => {
    const list = checks.filter((_, i) => which(i)).map((c) => `- ${short(c)}`);
    return list.length ? [`${title}:`, ...list] : [];
  };
  return [
    `From the help article “${guideName(f)}”.`,
    ...part("Tried, didn't help", (i) => results[i] === "NOT_FIXED"),
    ...part("Couldn't do", (i) => results[i] === "CANT_DO"),
    ...part("Not tried", (i) => !results[i]),
  ].join("\n");
}

/** A ticket opened the usual way while a guided fix is going on: what they tried goes along, and the fix ends. */
export async function attachFix<T extends { id: string }>(tx: OrgTx, where: Where, open: (tried: string) => Promise<T>): Promise<T> {
  const f = await openOne(tx, where);
  const t = await open(f ? `\n\n${triedText(f)}` : "");
  if (f) await tx.fix.updateMany({ where: { id: f.id, status: "OPEN" }, data: { status: "TICKET", ticketId: t.id, lastAt: new Date() } });
  return t;
}
