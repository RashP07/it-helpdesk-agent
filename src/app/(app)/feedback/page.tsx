import { Suspense } from "react";
import Link from "next/link";
import { Badge, Card, CardBody, CardText, LinkButton } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { DAY_MS, localTime, sayDay, zoneOf } from "@/lib/days";
import { dbFor } from "@/lib/db";
import { feedbackList, feedbackTotals, type FeedbackRow } from "@/lib/feedback";
import { REASONS } from "@/lib/feedback-reasons";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../pager";
import { TEXT_LINK } from "../people";
import { ReviewButtons } from "./review-buttons";

type Search = { searchParams: Promise<{ show?: string; page?: string }> };

export default function FeedbackPage({ searchParams }: Search) {
  return (
    <PageShell title="Feedback">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

const DAYS = 30;
const DONE_AS: Record<string, string> = { FIXED: "Fixed", REOPENED: "Ticket opened again", NO_CHANGE: "Nothing to change" };

async function Content({ searchParams }: Search) {
  const { user, allowed } = await requirePage("feedback");
  if (!allowed) return <NoAccess page="Feedback" role={user.role} />;
  const q = await searchParams;
  const done = q.show === "done";
  const page = pageFrom(q.page);
  const [totals, { rows, total }, zone] = await Promise.all([
    feedbackTotals(user, new Date(new Date().getTime() - DAYS * DAY_MS)),
    feedbackList(user, done, { skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    zoneOf(dbFor(user.org.id)),
  ]);
  const day = (d: Date) => sayDay(localTime(zone, d).today);
  const tiles = [{ label: "Good answers", ...totals.answers }, { label: "Tickets that went well", ...totals.tickets }];

  return (
    <>
      <p className="m-0 text-ink-2">What people marked as bad, so you can improve a help article or finish a ticket. You see the one question and answer they sent, never the rest of their chat.</p>
      <dl className="m-0 grid grid-cols-2 gap-3">
        {tiles.map((t) => (
          <Card key={t.label}>
            <CardBody>
              <dt className="text-caption text-ink-3">{t.label}</dt>
              <dd className="m-0"><span className="text-h1 tabular-nums">{t.all ? `${t.good} of ${t.all}` : "None yet"}</span><div className="text-caption text-ink-3">Rated in the last {DAYS} days</div></dd>
            </CardBody>
          </Card>
        ))}
      </dl>
      <nav aria-label="Which feedback" className="flex flex-wrap gap-2">
        <LinkButton size="sm" variant={done ? "secondary" : "primary"} render={<Link href="/feedback" aria-current={done ? undefined : "page"} />}>To look at</LinkButton>
        <LinkButton size="sm" variant={done ? "primary" : "secondary"} render={<Link href="/feedback?show=done" aria-current={done ? "page" : undefined} />}>Done</LinkButton>
      </nav>
      {rows.length === 0 ? (
        <Card empty><CardText>{done ? "Nothing here yet." : "Nothing to look at. Bad answers and tickets show here when someone marks one."}</CardText></Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">{rows.map((f) => <li key={f.id}><Item f={f} day={day} /></li>)}</ul>
      )}
      {total > PAGE_SIZE && <Pager page={page} total={total} noun="marked as bad" href={(n) => `/feedback?${done ? "show=done&" : ""}page=${n}`} />}
    </>
  );
}

function Item({ f, day }: { f: FeedbackRow; day: (d: Date) => string }) {
  const reason = f.reason && REASONS[f.ticket ? "TICKET" : "ANSWER"][f.reason];
  return (
    <Card>
      <CardBody>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{f.ticket ? "Ticket" : "Answer"}</Badge>
            <span>{f.employee.name}</span>
            <span className="text-caption text-ink-3">{day(f.votedAt)}</span>
          </div>
          <div>
            <p className="m-0">{reason}</p>
            {f.comment && <p className="m-0 mt-1 whitespace-pre-wrap break-words text-ink-2">“{f.comment}”</p>}
          </div>
          {f.ticket && <p className="m-0 text-small"><span className="mono text-ink-3">#{f.ticket.number}</span> {f.ticket.title}<span className="text-ink-3">. Closed by {f.ticket.assignee?.name ?? "IT"}{f.ticket.closeNote ? `: ${f.ticket.closeNote}` : ""}</span></p>}
          {f.message && f.asked && (
            <dl className="m-0 flex flex-col gap-2 border-l-2 border-line pl-3 text-small">
              <div><dt className="text-caption text-ink-3">Question</dt><dd className="m-0 whitespace-pre-wrap break-words">{f.asked.question}</dd></div>
              <div><dt className="text-caption text-ink-3">Answer</dt><dd className="m-0 whitespace-pre-wrap break-words">{f.message.content}</dd></div>
            </dl>
          )}
          {f.asked && !f.reviewedAt && (
            <p className="m-0 text-small">
              {f.asked.articles.length > 0 ? (
                <>Articles it read: {f.asked.articles.map((a, i) => <span key={a.id}>{i > 0 && ", "}<Link className={TEXT_LINK} href={`/articles/${a.id}`}>{a.title}</Link></span>)}. </>
              ) : f.asked.searched ? "No help article matched. " : "It didn't use a help article. "}
              <Link className={TEXT_LINK} href={`/articles/new?from=${f.id}`}>Write a new article</Link>
            </p>
          )}
          {f.reviewedAt ? (
            <p className="m-0 text-small text-ink-3">{DONE_AS[f.outcome ?? ""]} by {f.reviewedBy?.name}, {day(f.reviewedAt)}{f.reply && <>. Reply: “{f.reply}”</>}</p>
          ) : (
            <ReviewButtons id={f.id} seen={f.votedAt.toISOString()} ticket={!!f.ticket} who={f.employee.name.split(" ")[0]} />
          )}
        </div>
      </CardBody>
    </Card>
  );
}
