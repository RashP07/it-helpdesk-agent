import { Suspense } from "react";
import { Badge, Card, CardText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { ticketStatus, ticketsFinished, ticketsToDo } from "@/lib/tickets";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { TicketButtons } from "./ticket-buttons";

export default function TicketsPage() {
  return (
    <PageShell title="Tickets">
      <Suspense fallback={<Loading />}>
        <TicketsContent />
      </Suspense>
    </PageShell>
  );
}

const PRIORITY_TONE = { LOW: "neutral", MEDIUM: "neutral", HIGH: "warning", URGENT: "danger" } as const;
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const words = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

async function TicketsContent() {
  const { user, allowed } = await requirePage("tickets");
  if (!allowed) return <NoAccess page="Tickets" role={user.role} />;

  const [todo, finished] = await Promise.all([ticketsToDo(user), ticketsFinished(user)]);

  return (
    <>
      <p className="text-ink-2">Work for the IT team. Requests for something new only appear here after the manager has approved them; problems come straight here.</p>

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
                    <TableCell className="min-w-56">
                      <span className="mono text-ink-3">#{t.number}</span> {t.title}
                      <div className="mt-1 break-words whitespace-pre-line text-caption text-ink-3">{t.description}</div>
                      {t.approver && <div className="mt-1 text-caption text-ink-3">Approved by {t.approver.name}</div>}
                    </TableCell>
                    <TableCell>
                      {t.requester.name}
                      <div className="text-caption text-ink-3">{t.requester.department.name}</div>
                    </TableCell>
                    <TableCell>
                      <Badge tone={PRIORITY_TONE[t.priority as keyof typeof PRIORITY_TONE] ?? "neutral"}>{words(t.priority)}</Badge>
                      <div className="mt-1 whitespace-nowrap text-caption text-ink-3">{day(t.createdAt)}</div>
                    </TableCell>
                    <TableCell>
                      <Badge tone={status.tone}>{t.status === "OPEN" ? "Open" : "In progress"}</Badge>
                      {t.assignee && <div className="mt-1 text-caption text-ink-3">{t.assignee.name}</div>}
                    </TableCell>
                    <TableCell className="w-px whitespace-nowrap">
                      <TicketButtons ticketId={t.id} number={t.number} started={t.status !== "OPEN"} installApp={t.installApp?.name} request={!!(t.installAppId || t.approverId)} requester={t.requester.name} />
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
                    <TableCell className="min-w-56"><span className="mono text-ink-3">#{t.number}</span> {t.title}</TableCell>
                    <TableCell>{t.requester.name}</TableCell>
                    <TableCell>{t.assignee?.name ?? ""}</TableCell>
                    <TableCell className="whitespace-nowrap">{t.resolvedAt ? day(t.resolvedAt) : ""}</TableCell>
                    <TableCell>
                      <Badge tone={status.tone}>{status.text}</Badge>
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
