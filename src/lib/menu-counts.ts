import { waitingCount } from "@/lib/approvals";
import type { CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";
import { feedbackToReviewCount } from "@/lib/feedback";
import { canOpenPage, type PageId } from "@/lib/permissions";
import { ticketsToDoCount } from "@/lib/tickets";

export type MenuCounts = Partial<Record<PageId, number>>;

/** Unread updates show on My requests, decisions waiting for this person on Approvals, and work waiting for IT on Tickets. */
export async function menuCounts(user: CurrentUser): Promise<MenuCounts> {
  const [requests, approvals, tickets, feedback] = await Promise.all([
    dbFor(user.org.id).notification.count({ where: { employeeId: user.id, readAt: null } }),
    canOpenPage(user, "approvals") ? waitingCount(user) : 0,
    canOpenPage(user, "tickets") ? ticketsToDoCount(user) : 0,
    canOpenPage(user, "feedback") ? feedbackToReviewCount(user) : 0,
  ]);
  return { requests, approvals, tickets, feedback };
}
