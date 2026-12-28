// IT tickets. The one place their rules live: the agent's tools, approvals, job changes and the
// Tickets page buttons all go through here.
//
//   Problem ("my VPN drops"):        OPEN, straight to IT
//   Request ("I need a monitor"):    AWAITING_APPROVAL ─manager approves→ OPEN
//                                                      ─manager denies→ CLOSED
//   Then IT:                         OPEN ─start→ IN_PROGRESS ─done→ CLOSED
//                                    either one ─deny / can't do it (with a reason)→ CLOSED
//                                    CLOSED ─it still doesn't work (feedback.ts)→ OPEN
//
// Every ticket with IT has a time limit (ticket-clock.ts). IT can put one on hold, with a reason the requester
// sees, and can change its priority: the agent only guesses it from what the employee said.
//
// An install ticket is a ticket with installAppId set. One opens by itself when someone gets access to
// an app that runs on the laptop. Only an IT admin can close it, and that's what "Installed" means.

import { writeAudit } from "@/lib/audit";
import { dbFor, isUniqueClash, type OrgTx, everyRow } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { AuditOutcome, TicketPriority } from "@/lib/domain";
import { decidesFor, mayDecideFor, waitingFor, whyDecides, withStandIn } from "@/lib/cover";
import { notify } from "@/lib/notify";
import { canOpenPage } from "@/lib/permissions";
import { ANSWERED_BY_IT, endHold, isStopped, loadRules, newPriority, progress, startClock, STILL_OPEN, timesFor } from "@/lib/ticket-clock";
import { sayMoment } from "@/lib/work-time";

type NewTicket = {
  title: string; description: string; category: string; priority: string; requesterId: string;
  installAppId?: string; approvalId?: string; status?: "AWAITING_APPROVAL"; approverId?: string;
  /** A day it has to be ready by, instead of the usual limit. */
  neededBy?: Date | null;
};

/**
 * Opens a ticket with the company's next free number (#1001, #1002, ...). Two tickets opened at the same moment
 * can both pick the same number; the database refuses the second, so it simply takes the next one.
 */
export async function openTicket(c: OrgTx, input: NewTicket) {
  // While the manager decides, IT's time doesn't run.
  const data = input.status === "AWAITING_APPROVAL" ? input : { ...input, ...startClock(await loadRules(c), input) };
  for (let attempt = 0; ; attempt++) {
    const last = await c.ticket.findFirst({ orderBy: { number: "desc" }, select: { number: true } });
    try {
      return await c.ticket.create({ data: { ...data, number: (last?.number ?? 1000) + 1 } });
    } catch (err) {
      if (!isUniqueClash(err) || attempt >= 4) throw err;
    }
  }
}

/** What it says, and the day it's needed by, changed. */
export async function describeTicket(c: OrgTx, id: string, description: string, neededBy: Date | null) {
  const t = await c.ticket.findUniqueOrThrow({ where: { id } });
  await c.ticket.update({ where: { id }, data: { description, neededBy, ...(t.clockFrom ? timesFor(await loadRules(c), { ...t, clockFrom: t.clockFrom, neededBy }) : {}) } });
}

// ---------------------------------------------------------------- Installing apps

/**
 * Asks IT to install an app someone just got access to. Returns null if the app opens in the browser.
 * Call it in the same transaction as the grant, so nobody gets access without the install being asked for.
 */
export async function openInstallTicket(
  c: OrgTx,
  { employeeId, app, approvalId, why }: { employeeId: string; app: { id: string; name: string; needsInstall: boolean }; approvalId?: string; why: string },
) {
  if (!app.needsInstall) return null;
  const waiting = await openInstall(c, employeeId, app.id);
  if (waiting) return waiting;
  const e = await c.employee.findUniqueOrThrow({
    where: { id: employeeId },
    include: { department: true, devices: { where: { type: "LAPTOP" }, orderBy: { purchasedAt: "desc" } } },
  });
  const laptop = e.devices.map((d) => `${d.model} (${d.serial})`).join(", ") || "none on record, check with them";
  return openTicket(c, {
    title: `Install ${app.name} on ${e.name.split(" ")[0]}'s laptop`,
    description: `For ${e.name}, ${e.department.name}. Laptop: ${laptop}. ${why}`,
    category: "SOFTWARE",
    priority: "MEDIUM",
    requesterId: employeeId,
    installAppId: app.id,
    approvalId,
  });
}

/** The install ticket IT still has to do for this person and app, if any. */
export function openInstall(c: OrgTx, employeeId: string, appId: string) {
  return c.ticket.findFirst({ where: { requesterId: employeeId, installAppId: appId, status: { in: STILL_OPEN } } });
}

// ---------------------------------------------------------------- Status in plain words

type TicketState = { status: string; closedAs: string | null; installAppId: string | null; pausedAt: Date | null; approver?: Parameters<typeof waitingFor>[0] | null };
export type TicketTone = "ok" | "info" | "warning" | "neutral" | "danger";
const CLOSED_AS: Record<string, { text: string; tone: TicketTone }> = {
  DENIED_BY_MANAGER: { text: "Denied by manager", tone: "danger" },
  DENIED_BY_IT: { text: "Denied by IT", tone: "danger" },
  NOT_DONE: { text: "Closed, not done", tone: "neutral" },
  NOT_NEEDED: { text: "Cancelled", tone: "neutral" },
};

/** Shown to the requester and given to the agent, so both say the same thing. */
export function ticketStatus(t: TicketState): { text: string; tone: TicketTone } {
  if (t.closedAs) return CLOSED_AS[t.closedAs] ?? CLOSED_AS.NOT_DONE;
  if (t.status === "AWAITING_APPROVAL") return { text: `Waiting for ${t.approver ? waitingFor(t.approver) : "approval"}`, tone: "warning" };
  if (t.pausedAt) return { text: "On hold", tone: "neutral" };
  if (t.status === "IN_PROGRESS") return { text: t.installAppId ? "IT is installing it" : "In progress", tone: "warning" };
  if (t.status === "OPEN") return { text: t.installAppId ? "Waiting for IT to install" : "Open", tone: "info" };
  if (t.installAppId) return { text: "Installed", tone: "ok" };
  return { text: t.status === "RESOLVED" ? "Resolved" : "Closed", tone: "ok" };
}

// ---------------------------------------------------------------- The manager's step

const toApprove = (user: CurrentUser) => ({ ...decidesFor(user), requesterId: { not: user.id }, status: "AWAITING_APPROVAL" });
export const ticketsToApproveCount = (user: CurrentUser) => dbFor(user.org.id).ticket.count({ where: toApprove(user) });

/** Ticket requests waiting for this person's yes or no. */
export function ticketsToApprove(user: CurrentUser) {
  return everyRow((p) => dbFor(user.org.id).ticket.findMany({ where: toApprove(user), include: withPeople, orderBy: { number: "asc" }, ...p }));
}

/** Ticket requests this person has decided, newest first. */
export function ticketsDecidedBy(user: CurrentUser, take = 20) {
  return dbFor(user.org.id).ticket.findMany({
    where: { approverId: user.id, OR: [{ approvedAt: { not: null } }, { closedAs: "DENIED_BY_MANAGER" }] },
    include: withPeople, orderBy: { number: "desc" }, take,
  });
}

/** Approve (it goes to IT) or deny (it closes, with a reason). Only the ticket's approver can. */
export async function decideTicket(actor: CurrentUser, ticketId: string, decision: "APPROVE" | "DENY", note?: string): Promise<TicketResult> {
  return recorded(actor, decision === "APPROVE" ? "approve_ticket" : "deny_ticket", ticketId, note, (tx) => decideStep(tx, actor, ticketId, decision, note?.trim()));
}

/** Runs one step and writes its audit row together, or neither. Then tells the requester. */
async function recorded(actor: CurrentUser, action: string, ticketId: string, note: string | undefined, step: (tx: OrgTx) => Promise<Outcome>): Promise<TicketResult> {
  const db = dbFor(actor.org.id);
  const result = await db.$transaction(async (tx) => {
    const r = await step(tx);
    const t = await tx.ticket.findUnique({ where: { id: ticketId }, select: { requesterId: true, approvalId: true } });
    await writeAudit(tx, actor.org.id, {
      actorId: actor.id, action, input: { ticketId, ...(note ? { note } : {}) }, outcome: r.outcome, detail: r.message,
      ...(t && { subjectId: t.requesterId, ticketId, requestId: t.approvalId }), rule: r.rule,
    });
    return r;
  });
  if (result.tell) await notify(db, result.tell.id, result.tell.text);
  return { ok: result.outcome !== "DENIED_BY_POLICY", message: result.message };
}

async function decideStep(db: OrgTx, actor: CurrentUser, ticketId: string, decision: "APPROVE" | "DENY", note: string | undefined): Promise<Outcome> {
  const t = await db.ticket.findUnique({ where: { id: ticketId }, include: { requester: true } });
  if (!t) return refuse("That ticket doesn't exist.");
  if (t.requesterId === actor.id) return refuse("You can't decide your own request.");
  if (!(await mayDecideFor(db, actor, t.approverId))) return refuse("This ticket is waiting for someone else.");
  if (t.status !== "AWAITING_APPROVAL") return refuse(`Ticket #${t.number} was already decided.`);
  if (decision === "DENY") {
    const bad = badReason(note);
    if (bad) return refuse(bad);
  }
  const now = new Date();
  const { count } = await db.ticket.updateMany({
    where: { id: t.id, status: "AWAITING_APPROVAL", approverId: t.approverId },
    // Whoever decided it is kept as the approver, so it shows in their own list.
    data: decision === "APPROVE"
      ? { status: "OPEN", approverId: actor.id, approvedAt: now, ...startClock(await loadRules(db), t, now) }
      : { status: "CLOSED", approverId: actor.id, resolvedAt: now, closedAs: "DENIED_BY_MANAGER", closeNote: note },
  });
  if (count !== 1) return refuse(`Ticket #${t.number} changed a moment ago. Refresh to see it.`);
  const what = `ticket #${t.number} (${t.title})`;
  const rule = await whyDecides(db, actor, t.approverId!);
  return decision === "APPROVE"
    ? { outcome: "APPROVED", rule, message: `Approved ${what} for ${t.requester.name}. It's with IT now.`, tell: { id: t.requesterId, text: `${actor.name} approved your ${what}. The IT team has it now.` } }
    : { outcome: "DENIED", rule, message: `Denied ${what} for ${t.requester.name}.`, tell: { id: t.requesterId, text: `${actor.name} denied your ${what}: ${note}` } };
}

/** Back to IT with a new time limit, because the person says it isn't solved. Returns why not, or null. */
export async function reopenTicket(db: OrgTx, ticketId: string): Promise<string | null> {
  const t = await db.ticket.findUniqueOrThrow({ where: { id: ticketId }, include: { requester: true, installApp: true } });
  const gone = "it can't be opened again";
  if (!(await db.ticket.count({ where: { id: ticketId, ...ANSWERED_BY_IT } }))) return `Ticket #${t.number} isn't closed by IT, so ${gone}.`;
  if (!t.requester.active) return `${t.requester.name} doesn't work here now, so ${gone}.`;
  if (t.installAppId) {
    if (!(await db.grant.count({ where: { employeeId: t.requesterId, appId: t.installAppId } }))) return `${t.requester.name} no longer has access to ${t.installApp!.name}, so ${gone}. They can ask for the app again.`;
    const other = await openInstall(db, t.requesterId, t.installAppId);
    if (other) return `Ticket #${other.number} is already open for the same install.`;
  }
  // The day it was needed by has passed, so the usual limit counts.
  const fresh = { status: "OPEN", resolvedAt: null, closedAs: null, closeNote: null, pausedAt: null, pauseNote: null, pausedMins: 0, pausedAll: 0, neededBy: null };
  const { count } = await db.ticket.updateMany({ where: { id: t.id, status: t.status, resolvedAt: t.resolvedAt }, data: { ...fresh, ...startClock(await loadRules(db), { priority: t.priority }) } });
  return count === 1 ? null : `Someone else changed ticket #${t.number} a moment ago. Refresh to see it.`;
}

type Outcome = { outcome: AuditOutcome; message: string; rule?: string; tell?: { id: string; text: string } };
const refuse = (message: string): Outcome => ({ outcome: "DENIED_BY_POLICY", message });
function badReason(note: string | undefined) {
  if (!note || note.length < 3) return "Please give a short reason.";
  return note.length > 300 ? "Keep the reason under 300 characters." : null;
}

// ---------------------------------------------------------------- The Tickets page (IT admins)

const withPeople = {
  requester: { include: { department: true } },
  assignee: true,
  approver: withStandIn,
  installApp: true,
} as const;
const URGENCY: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** Everything the company still has to do: urgent ones first, then what's due first. On hold and without a limit come last. */
export async function ticketsToDo(user: CurrentUser) {
  const rows = await everyRow((p) => dbFor(user.org.id).ticket.findMany({ where: { status: { in: STILL_OPEN } }, include: withPeople, orderBy: { number: "asc" }, ...p }));
  const due = (t: (typeof rows)[number]) => (isStopped(t) ? Infinity : t.dueAt ? +t.dueAt : 9e15);
  const urgent = (t: (typeof rows)[number]) => (t.priority === "URGENT" && !isStopped(t) ? 0 : 1);
  return rows.sort((a, b) => urgent(a) - urgent(b) || (due(a) === due(b) ? (URGENCY[a.priority] ?? 9) - (URGENCY[b.priority] ?? 9) : due(a) - due(b)));
}

export function ticketsFinished(user: CurrentUser, take = 20) {
  return dbFor(user.org.id).ticket.findMany({ where: { status: { in: ["RESOLVED", "CLOSED"] }, OR: [{ closedAs: null }, { closedAs: { not: "DENIED_BY_MANAGER" } }] }, include: withPeople, orderBy: { resolvedAt: "desc" }, take });
}

export function ticketsToDoCount(user: CurrentUser) {
  return dbFor(user.org.id).ticket.count({ where: { status: { in: STILL_OPEN } } });
}

/** For the late report: what IT finished since then, on time or not, and what is late now. Newest first. */
export async function timeReport(user: CurrentUser, since: Date, now = new Date()) {
  const db = dbFor(user.org.id);
  const [rules, finished, open] = await Promise.all([
    loadRules(db),
    everyRow((p) => db.ticket.findMany({ where: { ...ANSWERED_BY_IT, dueAt: { not: null }, resolvedAt: { gte: since } }, include: { requester: { select: { name: true } }, assignee: { select: { name: true } } }, orderBy: [{ resolvedAt: "desc" }, { id: "asc" }], ...p })),
    everyRow((p) => db.ticket.findMany({ where: { status: { in: STILL_OPEN }, dueAt: { lte: now } }, include: { requester: { select: { name: true } }, assignee: { select: { name: true } } }, orderBy: [{ dueAt: "asc" }, { id: "asc" }], ...p })),
  ]);
  const lateBy = (t: (typeof finished)[number], end: Date) => { const p = progress(rules, { ...t, pausedAt: null }, end); return p?.state === "late" ? p : null; };
  return {
    finished: finished.map((t) => ({ ...t, late: t.resolvedAt! > t.dueAt! ? lateBy(t, t.resolvedAt!) : null })),
    lateNow: open.filter((t) => !isStopped(t)).map((t) => ({ ...t, late: lateBy(t, now) })),
  };
}

/** NO = deny a request, or say a problem can't be fixed. HOLD = waiting for something IT can't speed up. */
export type TicketAction = "START" | "DONE" | "NO" | "HOLD" | "RESUME";
export type TicketResult = { ok: boolean; message: string };
const AUDIT_NAME: Record<TicketAction, string> = { START: "start_ticket", DONE: "complete_ticket", NO: "refuse_ticket", HOLD: "hold_ticket", RESUME: "resume_ticket" };

/** Move a ticket along. Never throws for a rule violation: it returns { ok: false, message }. */
export async function workTicket(actor: CurrentUser, ticketId: string, action: TicketAction, note?: string): Promise<TicketResult> {
  return recorded(actor, AUDIT_NAME[action], ticketId, note, (tx) => work(tx, actor, ticketId, action, note?.trim()));
}

/** IT decides how urgent something is. */
export const setPriority = (actor: CurrentUser, ticketId: string, priority: TicketPriority): Promise<TicketResult> =>
  recorded(actor, "ticket_priority", ticketId, priority, async (tx) => {
    if (!canOpenPage(actor, "tickets")) return refuse("Only IT admins can work on tickets.");
    const t = await tx.ticket.findUnique({ where: { id: ticketId } });
    if (!t || !STILL_OPEN.includes(t.status)) return refuse(t ? `Ticket #${t.number} isn't open.` : "That ticket doesn't exist.");
    if (t.priority === priority) return refuse(`Ticket #${t.number} already has that priority.`);
    const rules = await loadRules(tx);
    const data = newPriority(rules, t, priority);
    const { count } = await tx.ticket.updateMany({ where: { id: t.id, status: t.status, priority: t.priority, pausedAt: t.pausedAt }, data });
    if (count !== 1) return refuse(`Someone else changed ticket #${t.number} a moment ago. Refresh to see it.`);
    const [was, is] = [t.priority.toLowerCase(), priority.toLowerCase()];
    const due = "dueAt" in data && data.dueAt && !t.pausedAt ? ` It's now due ${sayMoment(rules.hours.zone, data.dueAt)}.` : "";
    return { outcome: "SUCCESS", message: `Ticket #${t.number} changed from ${was} to ${is} priority.${due}`, tell: { id: t.requesterId, text: `IT changed your ticket #${t.number} (${t.title}) from ${was} to ${is} priority.` } };
  });

async function work(
  db: OrgTx,
  actor: CurrentUser,
  ticketId: string,
  action: TicketAction,
  note: string | undefined,
): Promise<Outcome> {
  if (!canOpenPage(actor, "tickets")) return refuse("Only IT admins can work on tickets.");

  const t = await db.ticket.findUnique({ where: { id: ticketId }, include: { installApp: true, requester: true } });
  if (!t) return refuse("That ticket doesn't exist.");
  if (t.status === "AWAITING_APPROVAL") return refuse(`Ticket #${t.number} is still waiting for the manager.`);
  if (!STILL_OPEN.includes(t.status)) return refuse(`Ticket #${t.number} is already closed.`);
  const who = t.requester.name;
  const app = t.installApp?.name;
  // Only change it if it's still as we read it: two people may click at the same moment.
  const now = new Date();
  const change = async (data: { status: string; resolvedAt?: Date; closedAs?: string; closeNote?: string; pausedAt?: Date; pauseNote?: string }) => {
    const hold = action === "HOLD" ? {} : endHold(await loadRules(db), t, now); // working on it again, or done with it
    return (await db.ticket.updateMany({ where: { id: t.id, status: t.status, pausedAt: t.pausedAt }, data: { ...hold, ...data, assigneeId: actor.id } })).count === 1;
  };
  const tooLate = () => refuse(`Someone else changed ticket #${t.number} a moment ago. Refresh to see it.`);

  if (action === "HOLD") {
    if (t.pausedAt) return refuse(`Ticket #${t.number} is already on hold.`);
    const bad = badReason(note);
    if (bad) return refuse(bad);
    if (!(await change({ status: "IN_PROGRESS", pausedAt: now, pauseNote: note }))) return tooLate();
    return {
      outcome: "SUCCESS",
      message: `Ticket #${t.number} is on hold.${t.neededBy ? " It still has to be ready on the day it's needed." : " Its time limit has stopped."}`,
      tell: { id: t.requesterId, text: `IT put your ticket #${t.number} (${t.title}) on hold: ${note}` },
    };
  }

  if (action === "RESUME") {
    if (!t.pausedAt) return refuse(`Ticket #${t.number} isn't on hold.`);
    if (!(await change({ status: "IN_PROGRESS" }))) return tooLate();
    return { outcome: "SUCCESS", message: `You're working on #${t.number} again: ${t.title}.`, tell: { id: t.requesterId, text: `IT is working on your ticket #${t.number} again: ${t.title}.` } };
  }

  if (action === "START") {
    if (t.status !== "OPEN") return refuse(`Ticket #${t.number} is already in progress.`);
    if (!(await change({ status: "IN_PROGRESS" }))) return tooLate();
    return {
      outcome: "SUCCESS",
      message: `You're working on #${t.number}: ${t.title}.`,
      tell: { id: t.requesterId, text: app ? `${actor.name} in IT is installing ${app} on your laptop (ticket #${t.number}).` : `${actor.name} in IT is working on your ticket #${t.number}: ${t.title}.` },
    };
  }

  if (action === "DONE") {
    if (t.installAppId) {
      const grant = await db.grant.findUnique({ where: { employeeId_appId: { employeeId: t.requesterId, appId: t.installAppId } } });
      if (!grant) return refuse(`${who} no longer has access to ${app}, so it shouldn't be installed. Deny it instead.`);
    }
    if (!(await change({ status: "CLOSED", resolvedAt: now }))) return tooLate();
    return {
      outcome: "SUCCESS",
      message: app ? `${app} is installed for ${who}. Ticket #${t.number} is closed.` : `Ticket #${t.number} is done and closed.`,
      tell: { id: t.requesterId, text: app ? `${app} is installed on your laptop. ${actor.name} closed ticket #${t.number}.` : `${actor.name} finished your ticket #${t.number}: ${t.title}. Did it help? Tell IT under Tickets on this page.` },
    };
  }

  const bad = badReason(note);
  if (bad) return refuse(bad);
  const isRequest = !!(t.installAppId || t.approverId);
  const closed = { status: "CLOSED", resolvedAt: now, closedAs: isRequest ? "DENIED_BY_IT" : "NOT_DONE", closeNote: note };
  // Saying no to an install also takes back the access that came with it, so the person can ask again later.
  if (!(await change(closed))) return tooLate();
  if (t.installAppId) await db.grant.deleteMany({ where: { employeeId: t.requesterId, appId: t.installAppId } });
  if (app) return {
    outcome: "DENIED",
    message: `Denied: ${app} won't be installed for ${who}, and their access is removed. Ticket #${t.number} is closed.`,
    tell: { id: t.requesterId, text: `IT didn't install ${app}: ${note} Your ${app} access was removed (ticket #${t.number}).` },
  };
  if (isRequest) return {
    outcome: "DENIED",
    message: `Denied ticket #${t.number} for ${who}. It's closed.`,
    tell: { id: t.requesterId, text: `IT denied your ticket #${t.number} (${t.title}): ${note}` },
  };
  return {
    outcome: "SUCCESS",
    message: `Ticket #${t.number} is closed without being done.`,
    tell: { id: t.requesterId, text: `IT closed your ticket #${t.number} (${t.title}) without doing it: ${note}` },
  };
}
