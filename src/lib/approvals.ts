// Approving and denying access requests (Stage 8). The one place these rules live:
// the Approvals page buttons, the agent's list tool and the tests all go through here.
//
//   Normal request:     PENDING (manager decides) ─approve→ APPROVED + access granted
//   High-risk request:  PENDING (manager decides) ─approve→ PENDING (any IT admin decides) ─approve→ APPROVED + access
//   Either step:        ─deny (with a reason)→ DENIED
//
// If the app runs on the laptop, the final approval also opens a ticket for IT to install it.
//
// Every decision is re-checked here, whatever the page showed: right person, right step,
// not your own request, requester still active and still eligible. One audit row per attempt.

import { writeAudit } from "@/lib/audit";
import { dbFor, type OrgTx, everyRow } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";
import type { AuditOutcome, Risk } from "@/lib/domain";
import { notify } from "@/lib/notify";
import { decidesFor, mayDecideFor, waitingFor, whyDecides, withStandIn } from "@/lib/cover";
import { decideAccess } from "@/lib/permissions";
import { tellApprovers } from "@/lib/tell-approver";
import { openInstallTicket, ticketsToApproveCount } from "@/lib/tickets";

export type Step = "MANAGER" | "IT_REVIEW";
export type Decision = "APPROVE" | "DENY";
export type DecisionResult = { ok: boolean; message: string };

type ApprovalState = {
  status: string;
  needsItReview: boolean;
  managerApprovedAt: Date | null;
};

/** Which step a pending request is at. */
export function stepOf(a: ApprovalState): Step | null {
  if (a.status !== "PENDING") return null;
  return a.needsItReview && a.managerApprovedAt ? "IT_REVIEW" : "MANAGER";
}

/** Plain words for a request's state, shown to the requester and given to the agent. */
export function statusText(a: ApprovalState & { approver: Parameters<typeof waitingFor>[0]; decisionNote: string | null }) {
  const step = stepOf(a);
  if (step === "MANAGER") return `Waiting for ${waitingFor(a.approver)}`;
  if (step === "IT_REVIEW") return "Waiting for IT review";
  if (a.status === "APPROVED") return "Approved";
  if (a.status === "DENIED") return a.decisionNote ? `Denied: ${a.decisionNote}` : "Denied";
  return a.status.toLowerCase();
}

const withPeople = { requester: true, app: true, approver: withStandIn, managerApprovedBy: true, decidedBy: true } as const;

const managerStep = (user: CurrentUser) => ({ ...decidesFor(user), requesterId: { not: user.id }, status: "PENDING", managerApprovedAt: null });
const itStep = (user: CurrentUser) => ({ status: "PENDING", needsItReview: true, managerApprovedAt: { not: null }, requesterId: { not: user.id }, managerApprovedById: { not: user.id } });

/** How many decisions wait for this person: the rows under "Waiting for you" on the Approvals page. */
export async function waitingCount(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const counts = await Promise.all([
    db.approval.count({ where: managerStep(user) }),
    user.role === "IT_ADMIN" ? db.approval.count({ where: itStep(user) }) : 0,
    ticketsToApproveCount(user),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

/** Requests waiting for this person: their reports' requests, those of a manager they stand in for, and (IT admins) high-risk requests at the IT step. */
export async function pendingFor(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const first = everyRow((p) => db.approval.findMany({
    where: managerStep(user),
    include: withPeople,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    ...p,
  }));
  const second =
    user.role === "IT_ADMIN"
      ? everyRow((p) => db.approval.findMany({
          where: itStep(user),
          include: withPeople,
          orderBy: [{ managerApprovedAt: "asc" }, { id: "asc" }],
          ...p,
        }))
      : Promise.resolve([]);
  const [a, b] = await Promise.all([first, second]);
  return [...a, ...b];
}

/** Requests this person has acted on, newest first. */
export function decidedBy(user: CurrentUser, take = 20) {
  return dbFor(user.org.id).approval.findMany({
    where: { OR: [{ decidedById: user.id }, { managerApprovedById: user.id }] },
    include: withPeople,
    orderBy: { createdAt: "desc" },
    take,
  });
}

/** Approve or deny one request. Never throws for a rule violation: it returns { ok: false, message }. */
export async function decide(
  actor: CurrentUser,
  approvalId: string,
  decision: Decision,
  note?: string,
): Promise<DecisionResult> {
  const db = dbFor(actor.org.id);
  // The decision and its audit row are saved together, or neither is.
  const result = await db.$transaction(async (tx) => {
    const r = await check(tx, actor, approvalId, decision, note?.trim());
    await writeAudit(tx, actor.org.id, {
      actorId: actor.id,
      action: decision === "APPROVE" ? "approve_request" : "deny_request",
      input: { approvalId, ...(note ? { note } : {}) },
      outcome: r.outcome,
      detail: r.message,
      ...r.about,
    });
    return r;
  });
  if (result.tell) await notify(db, result.tell.id, result.tell.text);
  return { ok: result.outcome === "APPROVED" || result.outcome === "DENIED" || result.outcome === "PENDING_APPROVAL", message: result.message };
}

type Checked = { outcome: AuditOutcome; message: string; tell?: { id: string; text: string }; about?: { subjectId: string; requestId: string; ticketId?: string; rule?: string } };

async function check(
  db: OrgTx,
  actor: CurrentUser,
  approvalId: string,
  decision: Decision,
  note: string | undefined,
): Promise<Checked> {
  // Another company's request isn't found at all, so it looks the same as one that doesn't exist.
  const a = await db.approval.findUnique({
    where: { id: approvalId },
    include: { requester: true, app: { include: { departments: true } } },
  });
  if (!a) return { outcome: "DENIED_BY_POLICY", message: "That request doesn't exist." };
  const about = { subjectId: a.requesterId, requestId: a.id };
  const refuse = (message: string) => ({ outcome: "DENIED_BY_POLICY" as const, message, about });
  const tell = (text: string) => ({ id: a.requesterId, text });

  const step = stepOf(a);
  if (!step) return refuse(`This request was already ${a.status.toLowerCase()}.`);
  if (a.requesterId === actor.id) return refuse("You can't decide your own request.");

  if (step === "MANAGER" && !(await mayDecideFor(db, actor, a.approverId))) return refuse("This request is waiting for someone else.");
  if (step === "IT_REVIEW") {
    if (actor.role !== "IT_ADMIN") return refuse("Only IT admins can do the IT review.");
    if (a.managerApprovedById === actor.id) return refuse("You approved the first step, so another IT admin must do the IT review.");
  }

  const who = a.requester.name;
  const appName = a.app.name;
  const decided = {
    ...about,
    rule: step === "IT_REVIEW" ? `${appName} is high risk, so an IT admin who didn't do the first approval decides too.` : await whyDecides(db, actor, a.approverId),
  };

  if (decision === "DENY") {
    if (!note || note.length < 3) return refuse("Please give a short reason for the denial.");
    if (note.length > 300) return refuse("Keep the reason under 300 characters.");
    const done = await db.approval.updateMany({
      where: { id: a.id, status: "PENDING", managerApprovedAt: a.managerApprovedAt },
      data: { status: "DENIED", decidedById: actor.id, decidedAt: new Date(), decisionNote: note },
    });
    if (done.count !== 1) return refuse("Someone else decided this request a moment ago. Refresh to see it.");
    return { outcome: "DENIED", about: decided, message: `Denied ${appName} for ${who}.`, tell: tell(`${actor.name} denied your ${appName} request: ${note}`) };
  }

  // APPROVE: the requester must still be active and still allowed this app (they may have changed department).
  if (!a.requester.active) return refuse(`${who} has left the company. Deny this request instead.`);
  const policy = decideAccess(
    { departmentId: a.requester.departmentId },
    { name: appName, risk: a.app.risk as Risk, allStaff: a.app.allStaff, departmentIds: a.app.departments.map((d) => d.departmentId) },
    false,
  );
  if (policy.kind === "NOT_ELIGIBLE") return refuse(`Can't approve: ${policy.reason} Deny this request instead.`);

  if (step === "MANAGER" && a.needsItReview) {
    const done = await db.approval.updateMany({
      where: { id: a.id, status: "PENDING", managerApprovedAt: null },
      data: { managerApprovedById: actor.id, managerApprovedAt: new Date() },
    });
    if (done.count !== 1) return refuse("Someone else decided this request a moment ago. Refresh to see it.");
    await tellApprovers(db, [{ approvalId: a.id }]);
    return {
      outcome: "PENDING_APPROVAL",
      about: decided,
      message: `Approved ${appName} for ${who}. It's high risk, so an IT admin reviews it next.`,
      tell: tell(`${actor.name} approved your ${appName} request. It's high risk, so an IT admin reviews it next.`),
    };
  }

  // Final approval: mark approved, grant access and ask IT to install it (all in decide()'s transaction).
  const done = await db.approval.updateMany({
    where: { id: a.id, status: "PENDING", managerApprovedAt: a.managerApprovedAt },
    data: { status: "APPROVED", decidedById: actor.id, decidedAt: new Date() },
  });
  if (done.count !== 1) return refuse("Someone else decided this request a moment ago. Refresh to see it.");
  await db.grant.upsert({
    where: { employeeId_appId: { employeeId: a.requesterId, appId: a.appId } },
    create: { employeeId: a.requesterId, appId: a.appId, source: `APPROVAL:${a.id}` },
    update: {},
  });
  const install = await openInstallTicket(db, {
    employeeId: a.requesterId, app: a.app, approvalId: a.id,
    why: `Approved by ${actor.name}. Reason: ${a.reason}`,
  });
  return install
    ? {
        outcome: "APPROVED",
        about: { ...decided, ticketId: install.id },
        message: `Approved ${appName} for ${who}. IT installs it next (ticket #${install.number}).`,
        tell: tell(`${actor.name} approved your ${appName} request. IT will install it on your laptop next (ticket #${install.number}).`),
      }
    : { outcome: "APPROVED", about: decided, message: `Approved: ${who} now has access to ${appName}.`, tell: tell(`${actor.name} approved your ${appName} request. You now have access.`) };
}
