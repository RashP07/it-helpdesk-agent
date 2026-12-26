import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Callout, Card, KeyValue, KeyValueItem, Timeline, TimelineItem } from "@/components";
import { sayWhen, storyOf, type Step } from "@/lib/audit-view";
import { requirePage } from "@/lib/auth/current-user";
import { zoneOf } from "@/lib/days";
import { dbFor } from "@/lib/db";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { TEXT_LINK } from "../../people";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function StoryPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<PageShell title="What happened"><Loading /></PageShell>}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: Props) {
  const { user, allowed } = await requirePage("audit");
  if (!allowed) return <PageShell title="What happened"><NoAccess page="the audit log" role={user.role} /></PageShell>;
  const p = await searchParams;
  const one = (key: string) => (typeof p[key] === "string" ? (p[key] as string).slice(0, 64) : undefined);
  const story = await storyOf(user, { request: one("request"), ticket: one("ticket"), entry: one("entry") });
  if (!story) notFound(); // also when it belongs to another company
  const zone = await zoneOf(dbFor(user.org.id));
  const TONE = { ok: "success", warning: "warning", danger: "danger", neutral: "neutral" } as const;

  return (
    <PageShell title={story.title}>
      <p className="m-0 -mt-4 text-small"><Link className={TEXT_LINK} href="/audit">Back to the audit log</Link></p>
      {story.now && <Callout tone={TONE[story.now.tone]} title="Now">{story.now.text}</Callout>}
      {(story.person || story.reason) && (
        <Card className="px-4">
          <KeyValue>
            {story.person && <KeyValueItem label="For"><Link className={TEXT_LINK} href={`/audit?person=${encodeURIComponent(story.person.id)}`}>{story.person.name}</Link></KeyValueItem>}
            {story.reason && <KeyValueItem label="Their reason">{story.reason}</KeyValueItem>}
          </KeyValue>
        </Card>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="font-heading">What happened</h2>
        <Timeline>
          {story.steps.map((s) => (
            <TimelineItem
              key={s.key} status={s.status} title={s.title} time={sayWhen(zone, s.at)}
              description={<>{s.text && <span className="block break-words">{s.text}</span>}{s.rule && <span className="block text-ink-2">Why: {s.rule}</span>}{!s.record && <span className="block">There&apos;s no record of this step. It&apos;s taken from the request itself.</span>}</>}
            >
              {s.record && <Record record={s.record} />}
            </TimelineItem>
          ))}
        </Timeline>
      </section>
    </PageShell>
  );
}

const SEAL = { OK: ["Not changed since it was saved", "ok"], CHANGED: ["Changed after it was saved", "danger"], OLD: ["Can't be checked: saved before checks began", "neutral"], OTHER_KEY: ["Can't be checked: the app's secret was changed since", "neutral"] } as const;

function Record({ record: r }: { record: NonNullable<Step["record"]> }) {
  return (
    <KeyValue>
      <KeyValueItem label="Record">{r.seq === null ? "No number" : `#${r.seq}`} <Badge tone={SEAL[r.state][1]}>{SEAL[r.state][0]}</Badge></KeyValueItem>
      {r.model && <KeyValueItem label="Done through">{r.chat ? "A chat with the agent. Chats are private, so it isn't shown here." : "The agent"}</KeyValueItem>}
      {r.model && <KeyValueItem label="AI model" mono>{r.model}</KeyValueItem>}
      {r.promptVersion && <KeyValueItem label="Its instructions" mono>version {r.promptVersion}</KeyValueItem>}
    </KeyValue>
  );
}
