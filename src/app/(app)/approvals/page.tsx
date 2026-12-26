import { Suspense } from "react";
import { Badge, Card, CardText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { decidedBy, pendingFor, statusText, stepOf } from "@/lib/approvals";
import { ticketStatus, ticketsDecidedBy, ticketsToApprove } from "@/lib/tickets";
import { dbFor } from "@/lib/db";
import { todayFor } from "@/lib/days";
import { isoDay } from "@/lib/cover";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { StandInCard } from "../stand-in-card";
import { DecisionButtons } from "./decision-buttons";

export default function ApprovalsPage() {
  return (
    <PageShell title="Approvals">
      <Suspense fallback={<Loading />}>
        <ApprovalsContent />
      </Suspense>
    </PageShell>
  );
}

const RISK_TONE = { LOW: "neutral", MEDIUM: "info", HIGH: "danger" } as const;
const STATUS_TONE = { PENDING: "warning", APPROVED: "ok", DENIED: "danger" } as const;
const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });

async function ApprovalsContent() {
  const { user, allowed } = await requirePage("approvals");
  if (!allowed) return <NoAccess page="Approvals" role={user.role} />;

  const [waiting, history, tickets, ticketHistory, me] = await Promise.all([
    pendingFor(user), decidedBy(user), ticketsToApprove(user), ticketsDecidedBy(user),
    dbFor(user.org.id).employee.findUnique({ where: { id: user.id }, include: { standIn: { select: { name: true } } } }),
  ]);
  const today = isoDay(await todayFor(dbFor(user.org.id)));
  const cover = me?.standIn && me.standInFrom && me.standInUntil && isoDay(me.standInUntil) >= today
    ? { name: me.standIn.name, from: isoDay(me.standInFrom), until: isoDay(me.standInUntil) } : null;
  /** Says so when it's another manager's request, which you're covering. */
  const covering = (approver: { id: string; name: string } | null) => approver && approver.id !== user.id && <div className="text-caption text-ink-3">For {approver.name}, who is away</div>;

  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Waiting for you</h2>
        {waiting.length + tickets.length === 0 ? (
          <Card empty><CardText>Nothing is waiting for your decision.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Requested by</TableHead>
                <TableHead>Request</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Step</TableHead>
                <TableHead><span className="sr-only">Decision</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {waiting.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    {a.requester.name}
                    <div className="text-caption text-ink-3">{day(a.createdAt)}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {a.app.name} <Badge tone={RISK_TONE[a.app.risk as keyof typeof RISK_TONE] ?? "neutral"}>{a.app.risk.toLowerCase()}</Badge>
                  </TableCell>
                  <TableCell truncate className="max-w-56 min-w-24" title={a.reason}>{a.reason}</TableCell>
                  <TableCell className="text-small">
                    {stepOf(a) === "IT_REVIEW" ? (
                      <>IT review<div className="text-caption text-ink-3">Approved by {a.managerApprovedBy?.name}</div></>
                    ) : a.needsItReview ? (
                      <>Manager<div className="text-caption text-ink-3">IT reviews next</div>{covering(a.approver)}</>
                    ) : (
                      <>Manager{covering(a.approver)}</>
                    )}
                  </TableCell>
                  <TableCell className="w-px whitespace-nowrap">
                    <DecisionButtons kind="app" id={a.id} requester={a.requester.name} what={a.app.name} />
                  </TableCell>
                </TableRow>
              ))}
              {tickets.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    {t.requester.name}
                    <div className="text-caption text-ink-3">{day(t.createdAt)}</div>
                  </TableCell>
                  <TableCell>
                    {t.title}
                    <div className="text-caption text-ink-3">Ticket #{t.number}</div>
                  </TableCell>
                  <TableCell className="max-w-56 min-w-24 break-words whitespace-pre-line text-small">{t.description}</TableCell>
                  <TableCell className="text-small">Manager<div className="text-caption text-ink-3">IT does it next</div>{covering(t.approver)}</TableCell>
                  <TableCell className="w-px whitespace-nowrap">
                    <DecisionButtons kind="ticket" id={t.id} requester={t.requester.name} what={`ticket #${t.number}`} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">When you&apos;re away</h2>
        <p className="m-0 text-small text-ink-2">Choose someone who can decide your team&apos;s requests on those days. You can still decide them too.</p>
        <StandInCard employeeId={user.id} who="You" current={cover} today={today} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">You decided</h2>
        {history.length + ticketHistory.length === 0 ? (
          <Card empty><CardText>Requests you approve or deny appear here.</CardText></Card>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Requested by</TableHead>
                <TableHead>Request</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>{a.requester.name}</TableCell>
                  <TableCell>{a.app.name}</TableCell>
                  <TableCell>
                    <Badge tone={STATUS_TONE[a.status as keyof typeof STATUS_TONE] ?? "neutral"}>{statusText(a)}</Badge>
                  </TableCell>
                </TableRow>
              ))}
              {ticketHistory.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>{t.requester.name}</TableCell>
                  <TableCell>{t.title} <span className="text-ink-3">#{t.number}</span></TableCell>
                  <TableCell>
                    {t.closedAs === "DENIED_BY_MANAGER" ? <Badge tone="danger">Denied</Badge> : (
                      <><Badge tone="ok">Approved</Badge><div className="mt-1 text-caption text-ink-3">IT: {ticketStatus(t).text}</div></>
                    )}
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
