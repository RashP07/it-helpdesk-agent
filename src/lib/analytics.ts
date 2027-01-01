// The numbers on the Analytics page. Only counts and sums, worked out from the real tickets, requests and
// chats each time the page opens, so they can't drift apart from them.
//
//   Chats are private: this never reads what anyone wrote. It uses when messages were sent and the saved
//   result of each tool the agent used, and gives back totals without names.
//
//   A chat counts once for each day it was used. What became of it, the first that fits:
//     TICKET     the person had a ticket opened during the chat or in the 24 hours after it, in the chat or not
//     APPROVAL   an app request went to someone to approve
//     NO_HELP    the last question got no answer, someone marked an answer as bad, or the last thing the agent
//                tried failed or found no article
//     ALONE      the agent looked something up or did something, and none of the above
//     TALK       the agent used no tool ("hello", "thanks"). Left out of the share, or it would look too good.
//   The agent can't know that a problem is really gone. The 24 hours catch people who gave up on it.
//
//   Guided fixes are where it does know, because the person says so. Each problem counts once:
//     FIXED      they said a check fixed it, and had no ticket opened in the 24 hours after
//     TICKET     it went to IT, or they had a ticket opened in those 24 hours
//     OPEN       they stopped, or never said how it went
//   The same problem again within 24 hours is the same problem: only the last try counts.

import { addDays, DAY_MS, zoneOf } from "@/lib/days";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { SavedStep } from "@/lib/chat/conversations";
import { dbFor, type OrgDb } from "@/lib/db";
import { NOT_FOUND, READS_ARTICLES, titlesIn } from "@/lib/docs/search";
import { NOT_HELPED } from "@/lib/fixes";
import { TICKET_CATEGORIES, type TicketCategory } from "@/lib/domain";
import { periodStart, type Period } from "@/lib/period";
import { canOpenPage } from "@/lib/permissions";
import { ANSWERED_BY_IT, isStopped, STILL_OPEN } from "@/lib/ticket-clock";
import { dayLength, loadHours, startOfDay, workingMins } from "@/lib/work-time";

export type ChatEnd = "ALONE" | "APPROVAL" | "TICKET" | "NO_HELP" | "TALK";
const TOP = 5;

type Said = { conversationId: string; role: string; createdAt: Date };
export type ChatDay = { employeeId: string; first: Date; last: Date; steps: SavedStep[]; unanswered: boolean; bad: boolean };

/** What became of one chat on one day. `tickets`: when that person's tickets were opened. */
export function endOf(c: ChatDay, tickets: Date[]): ChatEnd {
  if (tickets.some((t) => +t >= +c.first && +t <= +c.last + DAY_MS)) return "TICKET";
  if (c.steps.some((s) => s.outcome === "PENDING_APPROVAL")) return "APPROVAL";
  const last = c.steps.at(-1);
  if (c.unanswered || c.bad || last?.outcome === "ERROR" || last?.message === NOT_FOUND || (last && NOT_HELPED.includes(last.message))) return "NO_HELP";
  return last ? "ALONE" : "TALK";
}

export type FixEnd = "FIXED" | "TICKET" | "OPEN";
type Try = { employeeId: string; article: string; section: string; status: string; createdAt: Date; lastAt: Date };
/** Without the tries that were started again within a day. Oldest first, like they come. */
export const problems = (tries: Try[]) =>
  tries.filter((t, i) => !tries.slice(i + 1).some((n) => n.employeeId === t.employeeId && n.article === t.article && n.section === t.section && +n.createdAt <= +t.lastAt + DAY_MS));
export function fixEnd(f: Try, tickets: Date[]): FixEnd {
  if (f.status === "TICKET" || tickets.some((t) => +t >= +f.createdAt && +t <= +f.lastAt + DAY_MS)) return "TICKET";
  return f.status === "FIXED" ? "FIXED" : "OPEN";
}

/** The middle one. Half took less, half took more, so one very slow ticket doesn't change it much. */
export function middle(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export async function analytics(user: CurrentUser, days: Period, now = new Date()) {
  if (!canOpenPage(user, "analytics")) throw new Error("Only IT admins and company admins can see these numbers.");
  const db = dbFor(user.org.id);
  const [zone, hours, org] = await Promise.all([zoneOf(db), loadHours(db), db.organization.findUniqueOrThrow({ where: { id: user.org.id }, select: { createdAt: true } })]);
  const start = periodStart(zone, days, now);
  const before = startOfDay(zone, addDays(start.day, -days));
  const since = { gte: before, lte: now };

  const [opened, finished, open, chats, ai, asked, top, tries] = await Promise.all([
    db.ticket.findMany({ where: { createdAt: since }, select: { createdAt: true, category: true, requesterId: true } }),
    db.ticket.findMany({ where: { ...ANSWERED_BY_IT, resolvedAt: since }, select: { resolvedAt: true, dueAt: true, clockFrom: true, pausedMins: true } }),
    db.ticket.findMany({ where: { status: { in: STILL_OPEN } }, select: { dueAt: true, pausedAt: true, neededBy: true } }),
    chatDays(db, zone, before, now),
    aiCost(db, start.at, now),
    appsAskedFor(db, start.at, now),
    db.article.findMany({ select: { id: true, title: true } }),
    db.fix.findMany({ where: { createdAt: since }, select: { employeeId: true, article: true, section: true, status: true, createdAt: true, lastAt: true }, orderBy: { createdAt: "asc" } }),
  ]);

  const ticketsOf = new Map<string, Date[]>();
  for (const t of opened) ticketsOf.set(t.requesterId, [...(ticketsOf.get(t.requesterId) ?? []), t.createdAt]);

  const part = (from: Date, until: Date) => {
    const inside = (d: Date) => +d >= +from && +d < +until;
    const ends: Record<ChatEnd, number> = { ALONE: 0, APPROVAL: 0, TICKET: 0, NO_HELP: 0, TALK: 0 };
    for (const c of chats) if (inside(c.first)) ends[endOf(c, ticketsOf.get(c.employeeId) ?? [])]++;
    const fixes: Record<FixEnd, number> = { FIXED: 0, TICKET: 0, OPEN: 0 };
    for (const f of problems(tries)) if (inside(f.createdAt)) fixes[fixEnd(f, ticketsOf.get(f.employeeId) ?? [])]++;
    const done = finished.filter((t) => inside(t.resolvedAt!));
    const timed = done.filter((t) => t.clockFrom);
    const limited = done.filter((t) => t.dueAt);
    return {
      chats: { ...ends, all: ends.ALONE + ends.APPROVAL + ends.TICKET + ends.NO_HELP },
      fixes: { ...fixes, all: fixes.FIXED + fixes.TICKET + fixes.OPEN },
      opened: opened.filter((t) => inside(t.createdAt)).length,
      finished: done.length,
      withLimit: limited.length,
      onTime: limited.filter((t) => t.resolvedAt! <= t.dueAt!).length,
      // Working time from when IT got it, without the time on hold. Tickets from before time limits have no start.
      timed: timed.length,
      usualMins: middle(timed.map((t) => Math.max(0, workingMins(hours, t.clockFrom!, t.resolvedAt!) - t.pausedMins))),
    };
  };

  const end = new Date(+now + 1);
  const mine = opened.filter((t) => t.createdAt >= start.at);
  const articles = new Map<string, number>();
  let notFound = 0;
  for (const c of chats) {
    if (c.first < start.at) continue;
    const searches = c.steps.filter((s) => READS_ARTICLES.includes(s.tool));
    if (searches.some((s) => s.message === NOT_FOUND)) notFound++;
    for (const t of new Set(searches.flatMap((s) => titlesIn(s.message)))) articles.set(t, (articles.get(t) ?? 0) + 1);
  }

  return {
    now: part(start.at, end),
    // Nothing fair to compare with if the company wasn't here for all of the period before.
    before: org.createdAt <= before ? part(before, start.at) : null,
    open: open.length,
    lateNow: open.filter((t) => t.dueAt && t.dueAt <= now && !isStopped(t)).length,
    day: dayLength(hours),
    zone,
    steps: spread(zone, start.day, days, mine.map((t) => t.createdAt), finished.map((t) => t.resolvedAt!)),
    kinds: TICKET_CATEGORIES.map((kind) => ({ kind: kind as TicketCategory, count: mine.filter((t) => t.category === kind).length })).filter((k) => k.count).sort((a, b) => b.count - a.count),
    articles: most(articles).map((a) => ({ ...a, id: top.find((x) => x.title === a.name)?.id ?? null })),
    notFound,
    apps: asked,
    ai,
  };
}
export type Analytics = Awaited<ReturnType<typeof analytics>>;

const most = (counts: Map<string, number>) =>
  [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, TOP);

/** Every chat, cut into days. Reads when each message was sent, and what the tools gave back. Not the words. */
async function chatDays(db: OrgDb, zone: string, from: Date, until: Date): Promise<ChatDay[]> {
  const createdAt = { gte: from, lte: until };
  const [said, tools, bad, owners] = await Promise.all([
    db.message.findMany({ where: { createdAt, role: { in: ["user", "assistant"] } }, select: { id: true, conversationId: true, role: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    db.message.findMany({ where: { createdAt, role: "tool" }, select: { conversationId: true, role: true, createdAt: true, content: true }, orderBy: { createdAt: "asc" } }),
    db.feedback.findMany({ where: { vote: "BAD", messageId: { not: null } }, select: { messageId: true } }),
    db.conversation.findMany({ where: { messages: { some: { createdAt } } }, select: { id: true, employeeId: true } }),
  ]);
  const ownerOf = new Map(owners.map((o) => [o.id, o.employeeId]));
  const isBad = new Set(bad.map((f) => f.messageId));
  const dayAt = dayFinder(zone, from, until);
  const days = new Map<string, ChatDay>();
  const dayOf = (m: Said) => `${m.conversationId} ${dayAt(m.createdAt)}`;
  for (const m of said) {
    const employeeId = ownerOf.get(m.conversationId);
    if (!employeeId) continue;
    let d = days.get(dayOf(m));
    if (!d) {
      if (m.role !== "user") continue; // the answer to a question from before midnight
      days.set(dayOf(m), (d = { employeeId, first: m.createdAt, last: m.createdAt, steps: [], unanswered: true, bad: false }));
    }
    d.last = m.createdAt;
    d.unanswered = m.role === "user";
    if (isBad.has(m.id)) d.bad = true;
  }
  for (const m of tools) days.get(dayOf(m))?.steps.push(JSON.parse(m.content) as SavedStep);
  return [...days.values()];
}

/** Which day a moment is on there. Looks it up in a list of midnights: asking the calendar for each message is slow. */
function dayFinder(zone: string, from: Date, until: Date) {
  const starts: number[] = [];
  for (let d = addDays(new Date(Math.floor(+from / DAY_MS) * DAY_MS), -1); +d <= +until + 2 * DAY_MS; d = addDays(d, 1)) starts.push(+startOfDay(zone, d));
  return (at: Date) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= +at) lo = m; else hi = m - 1; }
    return lo;
  };
}

/** Opened and finished tickets for each day, week or month. Days are calendar days as midnight UTC, like everywhere. */
export type Step = { from: Date; to: Date; opened: number; finished: number };
export function spread(zone: string, first: Date, days: Period, opened: Date[], finished: Date[]): Step[] {
  const last = addDays(first, days - 1);
  const starts: Date[] = [];
  if (days === 365) for (let d = first; d <= last; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) starts.push(d);
  // Weeks are counted back from today, so the newest one is whole.
  else if (days === 90) { for (let d = addDays(last, -6); ; d = addDays(d, -7)) { starts.unshift(d < first ? first : d); if (d <= first) break; } }
  else for (let d = first; d <= last; d = addDays(d, 1)) starts.push(d);
  return starts.map((from, i) => {
    const next = starts[i + 1] ?? addDays(last, 1);
    const a = +startOfDay(zone, from), b = +startOfDay(zone, next);
    const count = (xs: Date[]) => xs.filter((x) => +x >= a && +x < b).length;
    return { from, to: addDays(next, -1), opened: count(opened), finished: count(finished) };
  });
}

/** The apps people asked for: sent to someone to approve, or given at once because they're low risk. */
async function appsAskedFor(db: OrgDb, from: Date, until: Date) {
  const [requests, given, apps] = await Promise.all([
    db.approval.findMany({ where: { createdAt: { gte: from, lte: until } }, select: { appId: true } }),
    db.grant.findMany({ where: { source: "AUTO_APPROVED", grantedAt: { gte: from, lte: until } }, select: { appId: true } }),
    db.app.findMany({ select: { id: true, name: true } }),
  ]);
  const nameOf = new Map(apps.map((a) => [a.id, a.name]));
  const counts = new Map<string, number>();
  for (const { appId } of [...requests, ...given]) counts.set(nameOf.get(appId)!, (counts.get(nameOf.get(appId)!) ?? 0) + 1);
  return most(counts);
}

async function aiCost(db: OrgDb, from: Date, until: Date) {
  const at = { gte: from, lte: until };
  const [kinds, noPrice, firstEver] = await Promise.all([
    db.aiUse.groupBy({ by: ["kind"], where: { at }, _sum: { costUsd: true }, orderBy: { kind: "asc" } }),
    db.aiUse.count({ where: { at, costUsd: null } }),
    db.aiUse.findFirst({ orderBy: { at: "asc" }, select: { at: true } }),
  ]);
  const of = (kind: string) => kinds.find((k) => k.kind === kind)?._sum.costUsd ?? 0;
  const answering = of("CHAT") + of("SEARCH");
  const counted = firstEver && firstEver.at > from ? firstEver.at : from;
  const answer = { role: "assistant", button: false }; // a button's answer uses no AI
  const [answers, uncounted] = await Promise.all([
    firstEver ? db.message.count({ where: { ...answer, createdAt: { gte: counted, lte: until } } }) : 0,
    db.message.count({ where: { ...answer, createdAt: { gte: from, ...(firstEver ? { lt: counted } : { lte: until }) } } }),
  ]);
  return {
    total: answering + of("ARTICLE"),
    articles: of("ARTICLE"),
    perAnswer: answers ? answering / answers : null,
    noPrice,
    /** Answers from before the cost was saved, so they're not in the total. */
    uncounted,
    since: uncounted && firstEver ? firstEver.at : null,
    any: kinds.length > 0,
  };
}

/** "$1.20", "$0.0031", "less than $0.0001". */
export function sayUsd(n: number) {
  if (n === 0) return "$0";
  if (n < 0.0001) return "less than $0.0001";
  return `$${n >= 0.1 ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n.toFixed(4)}`;
}
