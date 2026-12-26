import { Suspense } from "react";
import { Badge, Card, CardText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { dbFor } from "@/lib/db";
import { requirePage } from "@/lib/auth/current-user";
import { statusText, stepOf } from "@/lib/approvals";
import { withStandIn } from "@/lib/cover";
import { canRate } from "@/lib/feedback";
import { ticketStatus } from "@/lib/tickets";
import { zoneAt } from "@/lib/days";
import { isStopped, STILL_OPEN } from "@/lib/ticket-clock";
import { sayMoment } from "@/lib/work-time";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { MarkRead } from "./mark-read";
import { RateTicket } from "./rate-ticket";

export default function RequestsPage() {
  return (
    <PageShell title="My requests">
      <Suspense fallback={<Loading />}>
        <RequestsContent />
      </Suspense>
    </PageShell>
  );
}

const ACCESS_TONE = { PENDING: "warning", APPROVED: "ok", DENIED: "danger" } as const;
const PRIORITY_TONE = { LOW: "neutral", MEDIUM: "neutral", HIGH: "warning", URGENT: "danger" } as const;

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const words = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** When IT should be done with it, on the clock of the person's own office. */
function When({ t, zone }: { t: { status: string; dueAt: Date | null; pausedAt: Date | null; pauseNote: string | null; neededBy: Date | null }; zone: string }) {
  if (!STILL_OPEN.includes(t.status)) return null;
  const late = !!t.dueAt && t.dueAt <= new Date();
  const text = isStopped(t) ? null : !t.dueAt ? null : late ? `IT planned to finish it by ${sayMoment(zone, t.dueAt)}. It's taking longer.` : `IT plans to finish it by ${sayMoment(zone, t.dueAt)}.`;
  return (
    <>
      {t.pausedAt && t.pauseNote && <div className="mt-1 text-caption text-ink-3">{t.pauseNote}</div>}
      {text && <div className="mt-1 text-caption text-ink-3">{text}</div>}
    </>
  );
}

async function RequestsContent() {
  const { user, allowed } = await requirePage("requests");
  if (!allowed) return <NoAccess page="My requests" role={user.role} />;

  const db = dbFor(user.org.id);
  // Only what this person asked for. Nobody sees anyone else's requests or tickets here.
  const [access, tickets, zone] = await Promise.all([
    db.approval.findMany({
      where: { requesterId: user.id },
      include: { app: true, approver: withStandIn, managerApprovedBy: true, decidedBy: true, installTicket: true },
      orderBy: { createdAt: "desc" },
    }),
    db.ticket.findMany({ where: { requesterId: user.id }, include: { approver: withStandIn, feedback: true }, orderBy: { createdAt: "desc" } }),
    zoneAt(db, user.location),
  ]);
  const updates = await db.notification.findMany({ where: { employeeId: user.id }, orderBy: { createdAt: "desc" }, take: 8 });
  const unread = updates.filter((u) => !u.readAt).length;

  return (
    <>
      <p className="text-ink-2">Everything you asked IT for, whether through the chat or before. Ask the assistant for anything new.</p>

      {updates.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">Updates</h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {updates.map((u) => (
              <li key={u.id} className="flex items-start gap-3 rounded-control border border-line bg-surface px-3 py-2">
                <span className="flex-1 text-small">{u.text}</span>
                <span className="flex shrink-0 items-center gap-2 text-caption text-ink-3">
                  {!u.readAt && <Badge tone="info">New</Badge>}
                  {day(u.createdAt)}
                </span>
              </li>
            ))}
          </ul>
          {unread > 0 && <MarkRead />}
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Access requests</h2>
        {access.length === 0 ? (
          <Card empty><CardText>You have no access requests. Apps you got straight away (like Slack) don&apos;t need one.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>App</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Decided by</TableHead>
                <TableHead>Requested</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {access.map((a) => {
                const status = a.status as keyof typeof ACCESS_TONE;
                // Once approved, a laptop app isn't finished until IT has installed it.
                const install = a.installTicket && ticketStatus(a.installTicket);
                const itStep = stepOf(a) === "IT_REVIEW";
                return (
                  <TableRow key={a.id}>
                    <TableCell>{a.app.name}</TableCell>
                    <TableCell truncate className="min-w-40">{a.reason}</TableCell>
                    <TableCell>
                      {(a.managerApprovedBy ?? a.decidedBy ?? a.approver).name}
                      {a.needsItReview && <span className="text-ink-3">, then IT</span>}
                      {itStep && <div className="text-caption text-ink-3">{a.managerApprovedBy?.name} approved</div>}
                    </TableCell>
                    <TableCell>{day(a.createdAt)}</TableCell>
                    <TableCell className="min-w-44 whitespace-normal">
                      {install ? (
                        <>
                          <Badge tone={install.tone}>{install.text}</Badge>
                          <div className="mt-1 text-caption text-ink-3">
                            {a.installTicket!.closeNote ?? "Approved."} Ticket #{a.installTicket!.number}
                          </div>
                        </>
                      ) : (
                        <Badge tone={ACCESS_TONE[status] ?? "neutral"}>{a.status === "DENIED" ? "Denied" : statusText(a)}</Badge>
                      )}
                      {a.status === "DENIED" && a.decisionNote && (
                        <div className="mt-1 text-caption text-ink-3">{a.decisionNote}</div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Tickets</h2>
        {tickets.length === 0 ? (
          <Card empty><CardText>You have no tickets.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ticket</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Opened</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tickets.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="mono">#{t.number}</TableCell>
                  <TableCell truncate className="min-w-40">{t.title}</TableCell>
                  <TableCell>
                    <Badge tone={PRIORITY_TONE[t.priority as keyof typeof PRIORITY_TONE] ?? "neutral"}>{words(t.priority)}</Badge>
                  </TableCell>
                  <TableCell>{day(t.createdAt)}</TableCell>
                  <TableCell className="min-w-44 whitespace-normal">
                    <Badge tone={ticketStatus(t).tone}>{ticketStatus(t).text}</Badge>
                    <When t={t} zone={zone} />
                    {t.closeNote && <div className="mt-1 text-caption text-ink-3">{t.closeNote}</div>}
                    {canRate(t) && <RateTicket ticketId={t.id} number={t.number} vote={t.feedback && t.feedback.votedAt >= t.resolvedAt! ? t.feedback.vote : null} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
