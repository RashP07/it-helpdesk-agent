import { z } from "zod";
import { dbFor, isUniqueClash } from "@/lib/db";
import { decideAccess } from "@/lib/permissions";
import type { Risk } from "@/lib/domain";
import { statusText } from "@/lib/approvals";
import { openInstall, openInstallTicket, ticketStatus } from "@/lib/tickets";
import { defineTool } from "../types";
import { findApprover, hasItReviewer, waitingFor, withStandIn } from "@/lib/cover";
import { tellApprovers } from "@/lib/tell-approver";
import { findApp } from "./helpers";

const RULE: Record<string, string> = {
  LOW: "granted straight away",
  MEDIUM: "needs your manager's approval",
  HIGH: "needs your manager's and then IT's approval",
};
/** For the audit log: the company's rule for this app at that moment. */
const why = (app: { name: string; risk: string }) => `${app.name} is ${app.risk.toLowerCase()} risk, so it ${{ LOW: "is given straight away", MEDIUM: "needs a manager's approval", HIGH: "needs a manager's approval and then an IT admin's" }[app.risk]}.`;

export const listApps = defineTool({
  name: "list_apps",
  description: "List the company's apps and, for each, whether the employee has it, can request it (and what approval it needs), or can't get it.",
  input: z.object({}),
  async run(_input, { user }) {
    const db = dbFor(user.org.id);
    const [apps, grants, installs, recorded] = await Promise.all([
      db.app.findMany({ include: { departments: true }, orderBy: { name: "asc" } }),
      db.grant.findMany({ where: { employeeId: user.id }, select: { appId: true } }),
      db.ticket.findMany({ where: { requesterId: user.id, installAppId: { not: null }, status: { in: ["OPEN", "IN_PROGRESS"] } } }),
      db.grant.count(),
    ]);
    const has = new Set(grants.map((g) => g.appId));
    const rows = apps.map((a) => {
      const d = decideAccess(
        { departmentId: user.department.id },
        { name: a.name, risk: a.risk as Risk, allStaff: a.allStaff, departmentIds: a.departments.map((x) => x.departmentId) },
        has.has(a.id),
      );
      const install = installs.find((t) => t.installAppId === a.id);
      const status = d.kind === "ALREADY_HAS" ? (install ? `has access, but not installed yet: ${ticketStatus(install).text} (ticket #${install.number})` : "has access") : d.kind === "NOT_ELIGIBLE" ? "not available to your department" : `can request: ${RULE[a.risk]}`;
      return { app: a.name, description: a.description, status, use: a.needsInstall ? "installed by IT on the laptop" : "opens in the browser, nothing to install" };
    });
    return { outcome: "SUCCESS", message: !rows.length ? "The company hasn't listed any apps here yet. Offer a ticket to IT instead." : `${rows.length} apps.${recorded ? "" : " The company hasn't recorded who already has which app, so they may already have one that isn't marked."}`, data: rows };
  },
});

export const requestAccess = defineTool({
  name: "request_access",
  changes: true,
  description:
    "Request access to an app for the signed-in employee. Code checks the company policy: low-risk apps are granted at once, others create an approval request. Ask the employee for a short business reason first.",
  input: z.object({
    app: z.string().min(1).describe("App name or id, e.g. 'Figma' or 'aws-production'"),
    reason: z.string().min(3).max(500).describe("The employee's business reason"),
  }),
  async run({ app: appQuery, reason }, { user }) {
    const db = dbFor(user.org.id);
    const { app, similar } = await findApp(user, appQuery);
    if (!app) {
      const next = similar.length === 1
        ? `The closest is ${similar[0]}. If that's clearly what they mean, ask for it again by that exact name. Otherwise check with them first.`
        : similar.length ? `It could be ${similar.join(" or ")}. Ask them which one they mean.`
        : "Use list_apps to see the options.";
      return { outcome: "ERROR", message: `No app is called exactly "${appQuery.slice(0, 60)}", so nothing was requested. ${next}` };
    }

    const [grant, pending] = await Promise.all([
      db.grant.findUnique({ where: { employeeId_appId: { employeeId: user.id, appId: app.id } } }),
      db.approval.findFirst({ where: { requesterId: user.id, appId: app.id, status: "PENDING" }, include: { approver: withStandIn } }),
    ]);

    const decision = decideAccess(
      { departmentId: user.department.id },
      { name: app.name, risk: app.risk as Risk, allStaff: app.allStaff, departmentIds: app.departments.map((d) => d.departmentId) },
      !!grant,
    );

    switch (decision.kind) {
      case "ALREADY_HAS": {
        const install = await openInstall(db, user.id, app.id);
        return {
          outcome: "SUCCESS",
          message: install
            ? `Your ${app.name} access is already approved. IT hasn't installed it on your laptop yet: ${ticketStatus(install).text} (ticket #${install.number}).`
            : `You already have access to ${app.name}.`,
        };
      }

      case "NOT_ELIGIBLE":
        return { outcome: "DENIED_BY_POLICY", message: `Request refused by company policy. ${decision.reason}`, log: { rule: decision.reason } };

      case "AUTO_APPROVE": {
        let install;
        try {
          install = await db.$transaction(async (tx) => {
            await tx.grant.create({ data: { employeeId: user.id, appId: app.id, source: "AUTO_APPROVED" } });
            return openInstallTicket(tx, { employeeId: user.id, app, why: `Low-risk app, approved automatically. Reason: ${reason}` });
          });
        } catch (err) {
          // Two requests at the same moment: the other one granted it first.
          if (isUniqueClash(err)) return { outcome: "SUCCESS", message: `You already have access to ${app.name}.` };
          throw err;
        }
        return { outcome: "SUCCESS", message: `Done: you now have access to ${app.name} (low-risk app, approved automatically).${install ? ` IT will install it on your laptop (ticket #${install.number}).` : ""}`, log: { rule: why(app), ticketId: install?.id } };
      }

      case "NEEDS_MANAGER":
      case "NEEDS_MANAGER_AND_IT": {
        if (pending) return alreadyWaiting(app.name, pending);
        const approver = await findApprover(user);
        if (!approver) return { outcome: "ERROR", message: "Nothing was requested: nobody in the company can approve this for them. They have no manager, and there's no backup approver or other IT admin. A company admin can choose a backup approver on the Settings page." };
        const needsIt = decision.kind === "NEEDS_MANAGER_AND_IT";
        if (needsIt && !(await hasItReviewer(db, user.id, approver.id))) {
          return { outcome: "ERROR", message: `Nothing was requested: ${app.name} is high risk, so after ${approver.name} a second person, an IT admin, must approve too, and the company has nobody who can. A company admin needs to make one more person an IT admin first.` };
        }
        // Check again and create in one transaction, so two requests sent at the same moment
        // can't both create a waiting request for the same app.
        const created = await db.$transaction(async (tx) => {
          const waiting = await tx.approval.findFirst({ where: { requesterId: user.id, appId: app.id, status: "PENDING" }, include: { approver: withStandIn } });
          if (waiting) return { waiting };
          const approval = await tx.approval.create({
            data: { requesterId: user.id, approverId: approver.id, appId: app.id, reason, needsItReview: needsIt },
          });
          await tellApprovers(tx, [{ approvalId: approval.id }]);
          return { approval };
        });
        if ("waiting" in created && created.waiting) return alreadyWaiting(app.name, created.waiting);
        const approval = created.approval!;
        const then = app.needsInstall ? "Once it's approved, IT installs it on your laptop." : "You'll get access as soon as it's approved.";
        return {
          outcome: "PENDING_APPROVAL",
          message: needsIt
            ? `Request sent to ${approver.label}. ${app.name} is high risk, so after ${approver.name} approves, an IT admin must approve too. ${then}`
            : `Request sent to ${approver.label} for approval. ${then}`,
          data: { approvalId: approval.id },
          log: { rule: why(app), requestId: approval.id },
        };
      }
    }
  },
});

function alreadyWaiting(appName: string, pending: { id: string; approver: Parameters<typeof waitingFor>[0] }) {
  return {
    outcome: "PENDING_APPROVAL" as const,
    message: `You already have a request for ${appName} waiting for ${waitingFor(pending.approver)}.`,
    data: { approvalId: pending.id },
    log: { requestId: pending.id },
  };
}

export const listMyRequests = defineTool({
  name: "list_my_requests",
  description: "List the signed-in employee's own access requests and their status (waiting, approved, denied) who decides, and whether IT has installed the app.",
  input: z.object({}),
  async run(_input, { user }) {
    const requests = await dbFor(user.org.id).approval.findMany({
      where: { requesterId: user.id },
      include: { app: true, approver: withStandIn, managerApprovedBy: true, decidedBy: true, installTicket: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return {
      outcome: "SUCCESS",
      message: requests.length ? `${requests.length} request(s).` : "You have no access requests.",
      data: requests.map((r) => ({
        app: r.app.name,
        status: statusText(r),
        managerStep: r.managerApprovedBy
          ? `approved by ${r.managerApprovedBy.name}`
          : r.status === "PENDING"
            ? `waiting for ${waitingFor(r.approver)}`
            : null,
        itReviewNeeded: r.needsItReview,
        installation: r.installTicket
          ? `${ticketStatus(r.installTicket).text}${r.installTicket.closeNote ? `: ${r.installTicket.closeNote}` : ""} (ticket #${r.installTicket.number})`
          : !r.app.needsInstall ? null
            : r.status === "PENDING" ? "IT installs it after approval"
            : r.status === "APPROVED" ? "already set up, nothing left to do" : null,
        finalDecisionBy: r.decidedBy?.name ?? null,
        requested: r.createdAt.toISOString().slice(0, 10),
        decided: r.decidedAt?.toISOString().slice(0, 10) ?? null,
      })),
    };
  },
});
