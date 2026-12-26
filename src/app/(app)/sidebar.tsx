import { SignOutIcon } from "@phosphor-icons/react/dist/ssr";
import { Avatar, Button } from "@/components";
import { requireUser } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import { signOut } from "@/lib/auth/actions";
import { PAGES, canOpenPage, pagesFor, type PageId } from "@/lib/permissions";
import { feedbackToReviewCount } from "@/lib/feedback";
import { ticketsToDoCount } from "@/lib/tickets";
import { SidebarNav } from "./sidebar-nav";
import { RoleBadge, initials } from "./people";

export async function Sidebar() {
  const user = await requireUser();
  // Unread updates (request decisions, installs, job changes) show on My requests; work waiting for IT shows on Tickets.
  const [unread, todo, toReview] = await Promise.all([
    dbFor(user.org.id).notification.count({ where: { employeeId: user.id, readAt: null } }),
    canOpenPage(user, "tickets") ? ticketsToDoCount(user) : 0,
    canOpenPage(user, "feedback") ? feedbackToReviewCount(user) : 0,
  ]);
  const counts: Partial<Record<PageId, number>> = { requests: unread, tickets: todo, feedback: toReview };
  const items = pagesFor(user).map((id) => ({ id, label: PAGES[id].label, href: PAGES[id].href, count: counts[id] ?? 0 }));

  return (
    <div className="flex h-full flex-col gap-4 p-3">
      <div className="flex min-w-0 flex-col px-2 pt-1">
        <span className="font-heading">IT Helpdesk</span>
        <span className="truncate text-caption text-ink-3">{user.org.name}</span>
      </div>
      <SidebarNav items={items} />
      <div className="mt-auto flex flex-col gap-3 border-t border-line pt-3">
        <div className="flex items-center gap-2 px-1">
          <Avatar initials={initials(user.name)} round small />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-small font-heading">{user.name}</span>
            <span className="truncate text-caption text-ink-3">{user.title}</span>
          </div>
          <RoleBadge role={user.role} />
        </div>
        <form action={signOut}>
          <Button type="submit" variant="ghost" size="sm" icon={<SignOutIcon />}>Sign out</Button>
        </form>
      </div>
    </div>
  );
}
