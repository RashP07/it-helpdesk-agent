import { Suspense } from "react";
import Link from "next/link";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { DAY_MS, sayDay, zoneOf, localTime } from "@/lib/days";
import { dbFor } from "@/lib/db";
import { TICKET_PRIORITIES } from "@/lib/domain";
import { timeReport } from "@/lib/tickets";
import { sayMins } from "@/lib/work-time";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../../pager";

type Search = { searchParams: Promise<{ days?: string; page?: string }> };

export default function ReportPage({ searchParams }: Search) {
  return (
    <PageShell title="On time or late">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

const PERIODS = [7, 30, 90, 365];
const words = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const share = (part: number, all: number) => `${Math.floor((part / all) * 100)}%`; // never 100% when one was late

async function Content({ searchParams }: Search) {
  const { user, allowed } = await requirePage("tickets");
  if (!allowed) return <NoAccess page="this report" role={user.role} />;
  const q = await searchParams;
  const days = PERIODS.find((d) => String(d) === q.days) ?? 30;
  const page = pageFrom(q.page);
  const now = new Date();
  const [{ finished, lateNow }, zone] = await Promise.all([timeReport(user, new Date(+now - days * DAY_MS), now), zoneOf(dbFor(user.org.id))]);
  const late = finished.filter((t) => t.late);
  const rows = [...TICKET_PRIORITIES].reverse().map((p) => {
    const all = finished.filter((t) => t.priority === p);
    return { p, all: all.length, late: all.filter((t) => t.late).length };
  }).filter((r) => r.all);
  const day = (d: Date) => sayDay(localTime(zone, d).today);
  const list = (items: { id: string; number: number; title: string; priority: string; requester: { name: string }; assignee: { name: string } | null; resolvedAt: Date | null; late: { mins: number; day: number } | null }[], closed: boolean) => (
    <Table>
      <TableHeader>
        <TableRow><TableHead>Ticket</TableHead><TableHead>For</TableHead><TableHead>Priority</TableHead><TableHead>With</TableHead>{closed && <TableHead>Closed</TableHead>}<TableHead>Late by</TableHead></TableRow>
      </TableHeader>
      <TableBody>
        {items.map((t) => (
          <TableRow key={t.id}>
            <TableCell className="min-w-48 whitespace-normal"><span className="mono text-ink-3">#{t.number}</span> {t.title}</TableCell>
            <TableCell>{t.requester.name}</TableCell>
            <TableCell>{words(t.priority)}</TableCell>
            <TableCell>{t.assignee?.name ?? "Nobody yet"}</TableCell>
            {closed && <TableCell className="whitespace-nowrap">{t.resolvedAt && day(t.resolvedAt)}</TableCell>}
            <TableCell><Badge tone="danger" className="whitespace-nowrap">{t.late ? sayMins(t.late.mins, t.late.day) : "Now"}</Badge></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <>
      <p className="m-0 text-ink-2">Tickets the IT team finished, and whether that was within the time limit. Late times are working time. Waiting for a manager and time on hold don&apos;t count.</p>
      <nav aria-label="Period" className="flex flex-wrap gap-2">
        {PERIODS.map((d) => (
          <LinkButton key={d} size="sm" variant={d === days ? "primary" : "secondary"} render={<Link href={`/tickets/report?days=${d}`} aria-current={d === days ? "page" : undefined} />}>{d === 365 ? "Last year" : `Last ${d} days`}</LinkButton>
        ))}
      </nav>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Finished</h2>
        {finished.length === 0 ? <Card empty><CardText>No tickets with a time limit were finished in this period.</CardText></Card> : (
          <>
            <p className="m-0">{finished.length - late.length} of {finished.length} on time ({share(finished.length - late.length, finished.length)}).</p>
            <Table>
              <TableHeader><TableRow><TableHead>Priority</TableHead><TableHead align="end">Finished</TableHead><TableHead align="end">Late</TableHead><TableHead align="end">On time</TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.p}>
                    <TableCell>{words(r.p)}</TableCell>
                    <TableCell align="end" className="tabular-nums">{r.all}</TableCell>
                    <TableCell align="end" className="tabular-nums">{r.late}</TableCell>
                    <TableCell align="end" className="tabular-nums">{share(r.all - r.late, r.all)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        )}
      </section>

      {lateNow.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">Late and still open ({lateNow.length})</h2>
          {list(lateNow.slice(0, PAGE_SIZE), false)}
          {lateNow.length > PAGE_SIZE && <p className="m-0 text-caption text-ink-3">The {PAGE_SIZE} that have waited longest.</p>}
        </section>
      )}

      {late.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">Finished late</h2>
          {list(late.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), true)}
          <Pager page={page} total={late.length} noun={late.length === 1 ? "ticket" : "tickets"} href={(n) => `/tickets/report?days=${days}&page=${n}`} />
        </section>
      )}
    </>
  );
}
