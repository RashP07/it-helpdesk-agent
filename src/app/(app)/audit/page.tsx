import { Suspense } from "react";
import Link from "next/link";
import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Callout, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { auditProblems, lastCheck } from "@/lib/audit";
import { actionLabel, doneBy, outcomeOf, readFilters, sayWhen, searchAudit, toParams } from "@/lib/audit-view";
import { requirePage } from "@/lib/auth/current-user";
import type { CurrentUser } from "@/lib/auth/load-user";
import { zoneOf } from "@/lib/days";
import { dbFor } from "@/lib/db";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../pager";
import { TEXT_LINK } from "../people";
import { CheckNow } from "./check-now";
import { AuditFilters } from "./filters";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function AuditPage({ searchParams }: Props) {
  return (
    <PageShell title="Audit log">
      <Suspense fallback={<Loading />}>
        <AuditContent searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}

/** Where a row leads: the story of its request or ticket, or just the row. */
const storyLink = (r: { id: string; requestId: string | null; ticketId: string | null }) =>
  `/audit/story?${r.requestId ? `request=${r.requestId}` : r.ticketId ? `ticket=${r.ticketId}` : `entry=${r.id}`}`;

async function AuditContent({ searchParams }: Props) {
  const { user, allowed } = await requirePage("audit");
  if (!allowed) return <NoAccess page="the audit log" role={user.role} />;

  const params = await searchParams;
  const filters = readFilters(params);
  const db = dbFor(user.org.id);
  const [{ rows, total, page }, zone, person] = await Promise.all([
    searchAudit(user, filters, pageFrom(typeof params.page === "string" ? params.page : undefined), PAGE_SIZE),
    zoneOf(db),
    filters.person ? db.employee.findUnique({ where: { id: filters.person }, select: { name: true } }) : null,
  ]);
  const filtered = toParams(filters) !== "";

  return (
    <>
      <p className="m-0 text-ink-2">Everything people and the agent did here, and why it was allowed or not. Open a row to see the whole story of that request.</p>
      <CheckState user={user} zone={zone} />
      <AuditFilters key={toParams(filters)} initial={filters} personName={filters.person ? person?.name ?? "someone who isn't here" : null} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-caption text-ink-3">Times are in {zone.replaceAll("_", " ")}.</p>
        {total > 0 && (
          <LinkButton size="sm" icon={<DownloadSimpleIcon />} render={<a href={`/audit/download?${toParams(filters)}`} download />}>
            Download {total.toLocaleString("en-IN")} {total === 1 ? "record" : "records"}
          </LinkButton>
        )}
      </div>
      {rows.length === 0 ? (
        <Card empty><CardText>{filtered ? "Nothing matches. Try fewer filters." : "Nothing yet. Everything people and the agent do is recorded here."}</CardText></Card>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What they did</TableHead>
                <TableHead>Result</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="min-w-28 whitespace-normal text-ink-2">{sayWhen(zone, r.createdAt)}</TableCell>
                  <TableCell className="min-w-28 whitespace-normal">{doneBy(r)}</TableCell>
                  <TableCell className="min-w-36 whitespace-normal">
                    <Link className={TEXT_LINK} href={storyLink(r)}>{actionLabel(r.action)}</Link>
                    {r.about && <span className="block text-caption text-ink-3">About {r.about}</span>}
                    {r.state === "CHANGED" && <Badge tone="danger">Changed after it was saved</Badge>}
                  </TableCell>
                  <TableCell><Badge tone={outcomeOf(r.outcome).tone} className="whitespace-nowrap">{outcomeOf(r.outcome).text}</Badge></TableCell>
                  <TableCell className="min-w-48 whitespace-normal text-small text-ink-2"><span className="line-clamp-2 break-words">{r.detail}</span></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager page={page} total={total} noun={total === 1 ? "record" : "records"} href={(n) => `/audit?${toParams(filters, { page: String(n) })}`} />
        </>
      )}
    </>
  );
}

/** Were records changed or removed? From the last check: it runs by itself once a day. */
async function CheckState({ user, zone }: { user: CurrentUser; zone: string }) {
  const last = await lastCheck(user.org.id);
  const problems = last ? auditProblems(last.check) : [];
  const n = (x: number) => x.toLocaleString("en-IN");
  if (last && problems.length) {
    return (
      <Callout tone="danger" title="Someone may have changed this log" action={<CheckNow />}>
        {problems.join(" ")}{last.check.numbers.length > 0 && ` Record ${last.check.numbers.map((x) => `#${x}`).join(", ")}${last.check.changed + last.check.missing > last.check.numbers.length ? " and more" : ""}.`} The app never does this, so it was done directly in the database. Ask whoever can open the database. Checked {sayWhen(zone, last.at)}.
      </Callout>
    );
  }
  const cant = last ? last.check.old + last.check.otherKey : 0;
  return (
    <Callout tone={last ? "success" : "neutral"} title={!last ? "Not checked yet" : last.check.checked ? `${n(last.check.checked)} ${last.check.checked === 1 ? "record" : "records"} checked, none changed or missing` : "Nothing to check yet"} action={<CheckNow />}>
      {last ? `Checked ${sayWhen(zone, last.at)}.` : "The app checks once a day whether records were changed or removed."}
      {cant > 0 && ` ${n(cant)} can't be checked: they were saved before these checks began, or before the app's secret was changed.`}
    </Callout>
  );
}
