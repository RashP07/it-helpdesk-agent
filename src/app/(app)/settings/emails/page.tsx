import { Suspense } from "react";
import { Badge, Callout, Card, CardText, Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import { emailOn } from "@/lib/email";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../../pager";

type Props = { searchParams: Promise<{ page?: string }> };

export default function EmailsPage({ searchParams }: Props) {
  return (
    <PageShell title="Emails">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

const STATUS = {
  WAITING: { text: "Waiting", tone: "info" }, SENDING: { text: "Sending", tone: "info" }, SENT: { text: "Sent", tone: "ok" },
  TEST: { text: "Test, not sent", tone: "neutral" }, FAILED: { text: "Failed", tone: "danger" }, DROPPED: { text: "Not needed", tone: "neutral" },
} as const;

async function Content({ searchParams }: Props) {
  const { user, allowed } = await requirePage("settings");
  if (!allowed) return <NoAccess page="Emails" role={user.role} />;
  const db = dbFor(user.org.id);
  const total = await db.email.count();
  const page = Math.min(pageFrom((await searchParams).page), Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const emails = await db.email.findMany({ orderBy: [{ createdAt: "desc" }, { id: "asc" }], include: { employee: { select: { name: true, email: true } } }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
  return (
    <>
      {emailOn() ? (
        <Callout tone="info" title="Test mode: nothing is really sent">These are the emails people would get. Once a mail service is connected, they go out by themselves. An email leaves &ldquo;Waiting&rdquo; within about a minute.</Callout>
      ) : (
        <Callout tone="warning" title="Emails can't be sent yet">No mail service is connected, so the app writes no emails. People still see their updates inside the app.</Callout>
      )}
      {emails.length === 0 ? (
        <Card empty><CardText>No emails yet. Invites and reminders show up here.</CardText></Card>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {emails.map((e) => {
            const s = STATUS[e.status as keyof typeof STATUS] ?? STATUS.WAITING;
            return (
              <li key={e.id}>
                <Card>
                  <Collapsible className="px-4 py-2">
                    <CollapsibleTrigger meta={<Badge tone={s.tone}>{s.text}</Badge>}>{e.employee.name}: {e.subject}</CollapsibleTrigger>
                    <CollapsiblePanel>
                    <div className="flex flex-col gap-2 text-small">
                      <p className="m-0 text-ink-3">To {e.employee.name}, {e.sentTo ?? e.sendTo ?? e.employee.email} · {e.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC</p>
                      {e.problem && <p className="m-0 text-ink-2">{e.problem}</p>}
                      <p className="m-0 whitespace-pre-wrap break-words">{e.body.replaceAll("{{link}}", "(their own link, never kept here)").replaceAll("{{sign-in}}", "(the sign-in page)")}</p>
                    </div>
                    </CollapsiblePanel>
                  </Collapsible>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <Pager page={page} total={total} noun="emails" href={(n) => `/settings/emails?page=${n}`} />
    </>
  );
}
