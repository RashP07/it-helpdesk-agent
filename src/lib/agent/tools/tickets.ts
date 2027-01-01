import { z } from "zod";
import { dbFor } from "@/lib/db";
import { openTicket, ticketStatus } from "@/lib/tickets";
import { TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/domain";
import { attachFix } from "@/lib/fixes";
import { defineTool } from "../types";
import { zoneAt } from "@/lib/days";
import { isStopped, STILL_OPEN } from "@/lib/ticket-clock";
import { sayMoment } from "@/lib/work-time";
import { findApprover, withStandIn } from "@/lib/cover";
import { tellApprovers } from "@/lib/tell-approver";

export const createTicket = defineTool({
  name: "create_ticket",
  changes: true,
  description: "Open an IT support ticket for the signed-in employee, for something the agent can't do itself. A PROBLEM goes straight to IT. A REQUEST for something new goes to their manager first, and to IT once approved. For apps on the list_apps list use request_access instead.",
  input: z.object({
    type: z.enum(["PROBLEM", "REQUEST"]).describe(
      "REQUEST: they want something new, such as software that isn't on the app list, a licence, equipment, or a new laptop although theirs works. PROBLEM: something is broken, slow, lost or stolen (even if they ask for a replacement: IT decides whether to repair or replace), a security worry, something they should already have is missing, or they're only informing IT.",
    ),
    title: z.string().min(3).max(120),
    description: z.string().min(3).max(2000),
    reason: z.string().min(3).max(500).optional().describe("Why they need it for their work. Required for a REQUEST: the manager decides on it, so ask if they haven't said."),
    category: z.enum(TICKET_CATEGORIES),
    priority: z.enum(TICKET_PRIORITIES).default("MEDIUM"),
    for_guided_fix: z.boolean().optional().describe("True only if a guided fix is under way and this ticket is for that same problem. What they tried is then added to the ticket."),
  }),
  async run({ type, reason, for_guided_fix, ...input }, { user, by }) {
    if (type === "REQUEST" && !reason) return { outcome: "ERROR", message: "No ticket opened: a request needs a business reason for the manager to decide on. Ask the person why they need it." };
    if (reason) input.description = `${input.description}\nReason: ${reason}`;
    const approver = type === "REQUEST" ? await findApprover(user) : null;
    if (approver) {
      const ticket = await dbFor(user.org.id).$transaction(async (tx) => {
        const t = await openTicket(tx, { ...input, requesterId: user.id, status: "AWAITING_APPROVAL", approverId: approver.id });
        await tellApprovers(tx, [{ ticketId: t.id }]);
        return t;
      });
      return {
        outcome: "PENDING_APPROVAL",
        message: `Ticket #${ticket.number} ("${ticket.title}") was sent to ${approver.label} for approval. Once approved, it goes to the IT team.`,
        data: { number: ticket.number },
        log: { rule: "A request for something new needs a manager's approval before it goes to IT.", ticketId: ticket.id },
      };
    }
    const ticket = for_guided_fix && type === "PROBLEM"
      ? await dbFor(user.org.id).$transaction((tx) => attachFix(tx, { user, conversationId: by?.conversationId }, (tried) => openTicket(tx, { ...input, description: input.description + tried, requesterId: user.id })))
      : await openTicket(dbFor(user.org.id), { ...input, requesterId: user.id });
    return { outcome: "SUCCESS", message: `Ticket #${ticket.number} opened: "${ticket.title}" (${ticket.priority.toLowerCase()} priority).${ticket.dueAt ? ` IT plans to finish it by ${sayMoment(await zoneAt(dbFor(user.org.id), user.location), ticket.dueAt)}.` : ""}`, data: { number: ticket.number }, log: { ticketId: ticket.id, ...(type === "REQUEST" ? { rule: "Nobody in the company can approve it, so it went straight to IT." } : {}) } };
  },
});

/** What the person may know about the time limit. */
function planned(t: { status: string; dueAt: Date | null; pausedAt: Date | null; pauseNote: string | null; neededBy: Date | null }, zone: string) {
  if (!STILL_OPEN.includes(t.status)) return {};
  if (isStopped(t)) return { onHoldBecause: t.pauseNote };
  return t.dueAt ? { itPlansToFinishBy: sayMoment(zone, t.dueAt), ...(t.dueAt <= new Date() ? { takingLongerThanPlanned: true } : {}) } : {};
}

export const listMyTickets = defineTool({
  name: "list_my_tickets",
  description: "List the signed-in employee's IT tickets, newest first, optionally filtered by status.",
  input: z.object({ status: z.enum(TICKET_STATUSES).optional() }),
  async run({ status }, { user }) {
    const zone = await zoneAt(dbFor(user.org.id), user.location);
    const tickets = await dbFor(user.org.id).ticket.findMany({
      where: { requesterId: user.id, ...(status ? { status: status === "OPEN" ? { in: ["OPEN", "AWAITING_APPROVAL"] } : status } : {}) },
      include: { approver: withStandIn },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return {
      outcome: "SUCCESS",
      message: tickets.length ? `${tickets.length} ticket(s).` : "No tickets found.",
      data: tickets.map((t) => ({ number: t.number, title: t.title, status: ticketStatus(t).text, ...(t.closeNote ? { reason: t.closeNote } : {}), ...planned(t, zone), priority: t.priority, opened: t.createdAt.toISOString().slice(0, 10) })),
    };
  },
});

export const requestMfaReset = defineTool({
  name: "request_mfa_reset",
  changes: true,
  description:
    "The employee lost their phone or can't use their authenticator. MFA is never reset automatically: this opens an urgent ticket so IT can verify the person's identity first.",
  input: z.object({ reason: z.string().min(3).max(500) }),
  async run({ reason }, { user }) {
    const ticket = await openTicket(dbFor(user.org.id), {
      title: "MFA reset request",
      description: `${reason}\n\nIT must verify identity (video call with ID) before resetting.`,
      category: "ACCOUNT",
      priority: "URGENT",
      requesterId: user.id,
    });
    return {
      outcome: "SUCCESS",
      message: `For security, MFA can't be reset automatically. Urgent ticket #${ticket.number} is open; IT will contact you to verify your identity, then reset it.`,
      data: { number: ticket.number },
      log: { rule: "MFA is never reset before IT has checked who the person is.", ticketId: ticket.id },
    };
  },
});
