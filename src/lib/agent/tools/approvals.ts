import { z } from "zod";
import { defineTool } from "../types";
import { quote } from "./helpers";
import { pendingFor, stepOf } from "@/lib/approvals";
import { ticketsToApprove } from "@/lib/tickets";

export const listPendingApprovals = defineTool({
  name: "list_pending_approvals",
  othersText: true,
  description:
    "For managers and IT admins: list app and ticket requests waiting for the signed-in person's decision (their team's requests, and for IT admins the IT review of high-risk requests). Deciding happens on the Approvals page, not in chat.",
  input: z.object({}),
  async run(_input, { user }) {
    const [approvals, tickets] = await Promise.all([pendingFor(user), ticketsToApprove(user)]);
    const total = approvals.length + tickets.length;
    return {
      outcome: "SUCCESS",
      message: total ? `${total} request(s) waiting for you.` : "Nothing is waiting for your approval.",
      data: [...approvals.map((a) => ({
        requester: a.requester.name,
        app: a.app.name,
        written_by_requester: quote(a.reason),
        step: stepOf(a) === "IT_REVIEW" ? `IT review (manager ${a.managerApprovedBy?.name} approved)` : "your approval as manager",
        itReviewAfterYou: stepOf(a) === "MANAGER" && a.needsItReview,
      })), ...tickets.map((t) => ({ requester: t.requester.name, ticket: `#${t.number}`, written_by_requester: quote(t.title), step: "your approval as manager, then IT does it" }))],
    };
  },
});
