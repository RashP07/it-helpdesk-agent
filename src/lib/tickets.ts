// IT tickets. The one place their rules live: the agent's tools, approvals, job changes and the
// Tickets page buttons all go through here.
//
//   Problem ("my VPN drops"):        OPEN, straight to IT
//   Request ("I need a monitor"):    AWAITING_APPROVAL ─manager approves→ OPEN
//                                                      ─manager denies→ CLOSED
//   Then IT:                         OPEN ─start→ IN_PROGRESS ─done→ CLOSED
//                                    either one ─deny / can't do it (with a reason)→ CLOSED
//
// An install ticket is a ticket with installAppId set. One opens by itself when someone gets access to
// an app that runs on the laptop. Only an IT admin can close it, and that's what "Installed" means.

import { dbFor, isUniqueClash, type OrgTx, everyRow } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { AuditOutcome } from "@/lib/domain";
import { decidesFor, mayDecideFor, waitingFor, withStandIn } from "@/lib/cover";
import { notify } from "@/lib/notify";
import { canOpenPage } from "@/lib/permissions";

type NewTicket = {
  title: string; description: string; category: string; priority: string; requesterId: string;
  installAppId?: string; approvalId?: string; status?: "AWAITING_APPROVAL"; approverId?: string;
};

/** With IT: approved, or never needed approval. */
const STILL_OPEN = ["OPEN", "IN_PROGRESS"];

/**
 * Opens a ticket with the company's next free number (#1001, #1002, ...). Two tickets opened at the same moment
 * can both pick the same number; the database refuses the second, so it simply takes the next one.
 */
export async function openTicket(c: OrgTx, data: NewTicket) {
  for (let attempt = 0; ; attempt++) {
    const last = await c.ticket.findFirst({ orderBy: { number: "desc" }, select: { number: true } });
    try {
      return await c.ticket.create({ data: { ...data, number: (last?.number ?? 1000) + 1 } });
    } catch (err) {
      if (!isUniqueClash(err) || attempt >= 4) throw err;
    }
  }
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

type TicketState = { status: string; closedAs: string | null; installAppId: string | null; approver?: Parameters<typeof waitingFor>[0] | null };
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
  if (t.status === "IN_PROGRESS") return { text: t.installAppId ? "IT is installing it" : "In progress", tone: "warning" };
  if (t.status === "OPEN") return { text: t.installAppId ? "Waiting for IT to install" : "Open", tone: "info" };
  if (t.installAppId) return { text: "Installed", tone: "ok" };
  return { text: t.status === "RESOLVED" ? "Resolved" : "Closed", tone: "ok" };
}

// ---------------------------------------------------------------- The manager's step

/** Ticket requests waiting for this person's yes or no. */
export function ticketsToApprove(user: CurrentUser) {
  return everyRow((p) => dbFor(user.org.id).ticket.findMany({ where: { ...decidesFor(user), requesterId: { not: user.id }, status: "AWAITING_APPROVAL" }, include: withPeople, orderBy: { number: "asc" }, ...p }));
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
    await tx.auditLog.create({
      data: { actorId: actor.id, action, input: JSON.stringify({ ticketId, ...(note ? { note } : {}) }), outcome: r.outcome, detail: r.message },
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
  const { count } = await db.ticket.updateMany({
    where: { id: t.id, status: "AWAITING_APPROVAL", approverId: t.approverId },
    // Whoever decided it is kept as the approver, so it shows in their own list.
    data: decision === "APPROVE"
      ? { status: "OPEN", approverId: actor.id, approvedAt: new Date() }
      : { status: "CLOSED", approverId: actor.id, resolvedAt: new Date(), closedAs: "DENIED_BY_MANAGER", closeNote: note },
  });
  if (count !== 1) return refuse(`Ticket #${t.number} changed a moment ago. Refresh to see it.`);
  const what = `ticket #${t.number} (${t.title})`;
  return decision === "APPROVE"
    ? { outcome: "APPROVED", message: `Approved ${what} for ${t.requester.name}. It's with IT now.`, tell: { id: t.requesterId, text: `${actor.name} approved your ${what}. The IT team has it now.` } }
    : { outcome: "DENIED", message: `Denied ${what} for ${t.requester.name}.`, tell: { id: t.requesterId, text: `${actor.name} denied your ${what}: ${note}` } };
}

type Outcome = { outcome: AuditOutcome; message: string; tell?: { id: string; text: string } };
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

/** Everything the company still has to do: most urgent first, then oldest first. */
export async function ticketsToDo(user: CurrentUser) {
  const rows = await everyRow((p) => dbFor(user.org.id).ticket.findMany({ where: { status: { in: STILL_OPEN } }, include: withPeople, orderBy: { number: "asc" }, ...p }));
  return rows.sort((a, b) => (URGENCY[a.priority] ?? 9) - (URGENCY[b.priority] ?? 9));
}

export function ticketsFinished(user: CurrentUser, take = 20) {
  return dbFor(user.org.id).ticket.findMany({ where: { status: { in: ["RESOLVED", "CLOSED"] }, OR: [{ closedAs: null }, { closedAs: { not: "DENIED_BY_MANAGER" } }] }, include: withPeople, orderBy: { resolvedAt: "desc" }, take });
}

export function ticketsToDoCount(user: CurrentUser) {
  return dbFor(user.org.id).ticket.count({ where: { status: { in: STILL_OPEN } } });
}

/** NO = deny a request, or say a problem can't be fixed. */
export type TicketAction = "START" | "DONE" | "NO";
export type TicketResult = { ok: boolean; message: string };
const AUDIT_NAME: Record<TicketAction, string> = { START: "start_ticket", DONE: "complete_ticket", NO: "refuse_ticket" };

/** Move a ticket along. Never throws for a rule violation: it returns { ok: false, message }. */
export async function workTicket(actor: CurrentUser, ticketId: string, action: TicketAction, note?: string): Promise<TicketResult> {
  return recorded(actor, AUDIT_NAME[action], ticketId, note, (tx) => work(tx, actor, ticketId, action, note?.trim()));
}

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
  const change = async (data: { status: string; resolvedAt?: Date; closedAs?: string; closeNote?: string }) =>
    (await db.ticket.updateMany({ where: { id: t.id, status: t.status }, data: { ...data, assigneeId: actor.id } })).count === 1;
  const tooLate = () => refuse(`Someone else changed ticket #${t.number} a moment ago. Refresh to see it.`);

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
    if (!(await change({ status: "CLOSED", resolvedAt: new Date() }))) return tooLate();
    return {
      outcome: "SUCCESS",
      message: app ? `${app} is installed for ${who}. Ticket #${t.number} is closed.` : `Ticket #${t.number} is done and closed.`,
      tell: { id: t.requesterId, text: app ? `${app} is installed on your laptop. ${actor.name} closed ticket #${t.number}.` : `${actor.name} finished your ticket #${t.number}: ${t.title}.` },
    };
  }

  const bad = badReason(note);
  if (bad) return refuse(bad);
  const isRequest = !!(t.installAppId || t.approverId);
  const closed = { status: "CLOSED", resolvedAt: new Date(), closedAs: isRequest ? "DENIED_BY_IT" : "NOT_DONE", closeNote: note };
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
