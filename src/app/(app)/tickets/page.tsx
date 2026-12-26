import { Suspense } from "react";
import Link from "next/link";
import { Badge, Card, CardText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import type { TicketPriority } from "@/lib/domain";
import { isStopped, loadRules, progress, wasLate, type Rules } from "@/lib/ticket-clock";
import { ticketStatus, ticketsFinished, ticketsToDo } from "@/lib/tickets";
import { sayMins, sayMoment } from "@/lib/work-time";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { TEXT_LINK } from "../people";
import { KeepFresh, Priority, TicketButtons } from "./ticket-buttons";

export default function TicketsPage() {
  return (
    <PageShell title="Tickets">
      <Suspense fallback={<Loading />}>
        <TicketsContent />
      </Suspense>
    </PageShell>
  );
}

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

type Timed = Awaited<ReturnType<typeof ticketsToDo>>[number];
/** Its status and the time left, in working time, with the moment it's due under it. */
function TimeLeft({ t, rules, status }: { t: Timed; rules: Rules; status: React.ReactNode }) {
  if (isStopped(t)) return <>{status}<div className="mt-1 text-caption text-ink-3">Since {sayMoment(rules.hours.zone, t.pausedAt!)}</div></>;
  const p = progress(rules, t);
  if (!p) return status;
  const time = sayMins(p.mins, p.day);
  return (
    <>
      <span className="flex flex-wrap gap-1">{status}<Badge className="whitespace-nowrap" tone={p.state === "late" ? "danger" : p.state === "soon" ? "warning" : "neutral"}>{p.state === "late" ? `${time} late` : `${time} left`}</Badge></span>
      <div className="mt-1 text-caption text-ink-3">{t.neededBy ? "Needed" : "Due"} {sayMoment(rules.hours.zone, t.dueAt!)}</div>
    </>
  );
}

async function TicketsContent() {
  const { user, allowed } = await requirePage("tickets");
  if (!allowed) return <NoAccess page="Tickets" role={user.role} />;

  const [todo, finished, rules] = await Promise.all([ticketsToDo(user), ticketsFinished(user), loadRules(dbFor(user.org.id))]);

  return (
    <>
      <p className="text-ink-2">Work for the IT team. Requests for something new only appear here after the manager has approved them; problems come straight here. The time left counts working hours only. <Link className={TEXT_LINK} href="/tickets/report">See what was late</Link>.</p>
      <KeepFresh />

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">To do</h2>
        {todo.length === 0 ? (
          <Card empty><CardText>No tickets are waiting.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ticket</TableHead>
                <TableHead>For</TableHead>
                <TableHead>Priority</TableHead>
                <TableHead>Status</TableHead>
                <TableHead><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {todo.map((t) => {
                const status = ticketStatus(t);
                return (
                  <TableRow key={t.id}>
                    <TableCell className="min-w-48 whitespace-normal">
                      <span className="mono text-ink-3">#{t.number}</span> {t.title}
                      <div className="mt-1 wrap-anywhere whitespace-pre-line text-caption text-ink-3">{t.description}</div>
                      {t.approver && <div className="mt-1 text-caption text-ink-3">Approved by {t.approver.name}</div>}
                    </TableCell>
                    <TableCell>
                      {t.requester.name}
                      <div className="text-caption text-ink-3">{t.requester.department.name}</div>
                    </TableCell>
                    <TableCell>
                      <Priority key={t.priority} ticketId={t.id} number={t.number} value={t.priority as TicketPriority} />
                      <div className="mt-1 whitespace-nowrap text-caption text-ink-3">{day(t.createdAt)}</div>
                    </TableCell>
                    <TableCell className="min-w-36 whitespace-normal">
                      <TimeLeft t={t} rules={rules} status={<Badge tone={status.tone}>{t.pausedAt ? "On hold" : t.status === "OPEN" ? "Open" : "In progress"}</Badge>} />
                      {t.assignee && <div className="mt-1 text-caption text-ink-3">{t.assignee.name}</div>}
                      {t.pauseNote && <div className="mt-1 text-caption text-ink-3">{t.pauseNote}</div>}
                    </TableCell>
                    <TableCell className="w-px whitespace-nowrap">
                      <TicketButtons ticketId={t.id} number={t.number} started={t.status !== "OPEN"} onHold={!!t.pausedAt} installApp={t.installApp?.name} request={!!(t.installAppId || t.approverId)} requester={t.requester.name} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Finished</h2>
        {finished.length === 0 ? (
          <Card empty><CardText>Closed tickets appear here.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ticket</TableHead>
                <TableHead>For</TableHead>
                <TableHead>By</TableHead>
                <TableHead>Closed</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {finished.map((t) => {
                const status = ticketStatus(t);
                return (
                  <TableRow key={t.id}>
                    <TableCell className="min-w-56 whitespace-normal"><span className="mono text-ink-3">#{t.number}</span> {t.title}</TableCell>
                    <TableCell>{t.requester.name}</TableCell>
                    <TableCell>{t.assignee?.name ?? ""}</TableCell>
                    <TableCell className="whitespace-nowrap">{t.resolvedAt ? day(t.resolvedAt) : ""}</TableCell>
                    <TableCell className="min-w-36 whitespace-normal">
                      <span className="flex flex-wrap gap-1"><Badge tone={status.tone}>{status.text}</Badge>{wasLate(t) && <Badge tone="danger">Late</Badge>}</span>
                      {t.closeNote && <div className="mt-1 text-caption text-ink-3">{t.closeNote}</div>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
