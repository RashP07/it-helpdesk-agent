import { Suspense } from "react";
import Link from "next/link";
import { Card, CardBody, CardText, Collapsible, CollapsiblePanel, CollapsibleTrigger, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { analytics, sayUsd, type Analytics } from "@/lib/analytics";
import { requirePage } from "@/lib/auth/current-user";
import { localTime, sayDay } from "@/lib/days";
import { PERIODS, periodName, readPeriod } from "@/lib/period";
import { canOpenPage } from "@/lib/permissions";
import { sayMins } from "@/lib/work-time";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { TEXT_LINK } from "../people";
import { TicketsChart } from "./tickets-chart";

type Search = { searchParams: Promise<{ days?: string }> };

export default function AnalyticsPage({ searchParams }: Search) {
  return (
    <PageShell title="Analytics">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

const KIND: Record<string, string> = { ACCESS: "Access", HARDWARE: "Laptops and equipment", NETWORK: "Network and VPN", SOFTWARE: "Apps and software", ACCOUNT: "Accounts and sign-in", OTHER: "Something else" };
/** A percentage of a handful says too much, so small numbers are shown as they are. Rounded down: never 100% when one is missing. */
const share = (part: number, all: number) => (all === 0 ? "None yet" : all < 10 ? `${part} of ${all}` : `${Math.floor((part / all) * 100)}%`);
const n = (x: number) => x.toLocaleString("en-IN");
const short = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

async function Content({ searchParams }: Search) {
  const { user, allowed } = await requirePage("analytics");
  if (!allowed) return <NoAccess page="Analytics" role={user.role} />;
  const days = readPeriod((await searchParams).days);
  const a = await analytics(user, days);
  const { now, before, ai } = a;
  const it = canOpenPage(user, "tickets"); // a company admin who isn't in IT can't open the ticket pages
  const earlier = (text: string) => (before ? `${text} in the ${days} days before` : null);

  const tiles: { label: string; value: string; more: (string | null)[]; link?: { href: string; text: string } }[] = [
    {
      label: "Finished by the agent alone", value: share(now.chats.ALONE, now.chats.all),
      more: [now.chats.all >= 10 ? `${n(now.chats.ALONE)} of ${n(now.chats.all)} chats` : "chats", before && before.chats.all ? earlier(share(before.chats.ALONE, before.chats.all)) : null],
    },
    {
      label: "Problems fixed without IT", value: share(now.fixes.FIXED, now.fixes.all),
      more: [now.fixes.all >= 10 ? `${n(now.fixes.FIXED)} of ${n(now.fixes.all)} problems` : now.fixes.all ? "problems" : null, now.fixes.all ? "counted when the person says it works" : null, before && before.fixes.all ? earlier(share(before.fixes.FIXED, before.fixes.all)) : null],
    },
    { label: "Tickets opened", value: n(now.opened), more: [`${n(now.finished)} finished by IT`, before && earlier(n(before.opened))] },
    {
      label: "Finished on time", value: share(now.onTime, now.withLimit),
      more: [now.withLimit >= 10 ? `${n(now.onTime)} of ${n(now.withLimit)} with a time limit` : now.withLimit ? "tickets with a time limit" : null, before?.withLimit ? earlier(share(before.onTime, before.withLimit)) : null],
      link: it ? { href: `/tickets/report?days=${days}`, text: "See which were late" } : undefined,
    },
    { label: "Usual time to finish", value: now.usualMins === null ? "None yet" : sayMins(now.usualMins, a.day), more: [now.timed >= 10 ? "working time; half took less" : now.timed ? `working time, from ${now.timed} ${now.timed === 1 ? "ticket" : "tickets"}` : null, before && before.usualMins !== null ? earlier(sayMins(before.usualMins, a.day)) : null] },
    { label: "With IT right now", value: n(a.open), more: [a.lateNow ? `${n(a.lateNow)} late` : "none late"], link: it ? { href: "/tickets", text: "Open tickets" } : undefined },
    {
      label: "Cost of the AI", value: ai.any ? sayUsd(ai.total) : "None yet",
      more: [ai.perAnswer === null ? null : `about ${sayUsd(ai.perAnswer)} for each answer`, ai.since ? `counted since ${sayDay(localTime(a.zone, ai.since).today)}` : null, ai.noPrice ? `${ai.noPrice} ${ai.noPrice === 1 ? "call" : "calls"} had no price, so it's a bit more` : null],
    },
  ];
  const label = (s: Analytics["steps"][number]) => (+s.from === +s.to ? short(s.from) : `${short(s.from)} to ${short(s.to)}`);
  const columns = a.steps.map((s) => ({ name: days === 365 ? s.from.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : short(s.from), full: `${label(s)} ${s.to.getUTCFullYear()}`, opened: s.opened, finished: s.finished }));

  return (
    <>
      <p className="m-0 text-ink-2">How IT support is doing. These are totals only: no names, and nothing anyone wrote in a chat.</p>
      <nav aria-label="Period" className="flex flex-wrap gap-2">
        {PERIODS.map((d) => (
          <LinkButton key={d} size="sm" variant={d === days ? "primary" : "secondary"} render={<Link href={`/analytics?days=${d}`} aria-current={d === days ? "page" : undefined} />}>{periodName(d)}</LinkButton>
        ))}
      </nav>
      <dl className="m-0 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((t) => (
          <Card key={t.label}>
            <CardBody>
              <dt className="text-small text-ink-2">{t.label}</dt>
              <dd className="m-0 flex flex-col">
                <span className="text-h2 font-heading">{t.value}</span>
                {t.more.filter(Boolean).map((m) => <span key={m} className="text-caption text-ink-3">{m}</span>)}
                {t.link && <Link href={t.link.href} className={`${TEXT_LINK} mt-1 w-fit text-small`}>{t.link.text}</Link>}
              </dd>
            </CardBody>
          </Card>
        ))}
      </dl>

      <Section title="What happened to the chats">
        {now.chats.all === 0 ? <Nothing>No chats in this period.</Nothing> : (
          <Bars rows={[
            { name: "The agent finished it alone", count: now.chats.ALONE },
            { name: "Became a ticket", count: now.chats.TICKET },
            { name: "Someone had to approve", count: now.chats.APPROVAL },
            { name: "The agent couldn't help", count: now.chats.NO_HELP },
          ]} />
        )}
        {now.chats.TALK > 0 && <Note>{n(now.chats.TALK)} more {now.chats.TALK === 1 ? "chat was" : "chats were"} only talk, like “hello” or “thanks”, so {now.chats.TALK === 1 ? "it isn't" : "they aren't"} counted.</Note>}
        {a.notFound > 0 && <Note>In {n(a.notFound)} {a.notFound === 1 ? "chat" : "chats"}, the agent looked for a help article and found none that fits. Chats are private, so you can&apos;t see the question unless the person marks the answer as bad.</Note>}
      </Section>

      <Section title="Problems the agent went through step by step">
        {now.fixes.all === 0 ? <Nothing>Nobody went through a fix in this period. It works when a help article has a list of things to try.</Nothing> : (
          <Bars rows={[
            { name: "Fixed, and the person said so", count: now.fixes.FIXED },
            { name: "Went to IT", count: now.fixes.TICKET },
            { name: "Stopped, or didn't say", count: now.fixes.OPEN },
          ]} />
        )}
      </Section>

      <Section title={days === 365 ? "Tickets each month" : days === 90 ? "Tickets each week" : "Tickets each day"}>
        {now.opened + now.finished === 0 ? <Nothing>No tickets were opened or finished in this period.</Nothing> : (
          <>
            <TicketsChart key={days} columns={columns} />
            <Collapsible>
              <CollapsibleTrigger>Show as a table</CollapsibleTrigger>
              <CollapsiblePanel>
                <Table>
                  <TableHeader><TableRow><TableHead>When</TableHead><TableHead align="end">Opened</TableHead><TableHead align="end">Finished by IT</TableHead></TableRow></TableHeader>
                  <TableBody>{columns.map((c) => <TableRow key={c.full}><TableCell>{c.full}</TableCell><TableCell align="end" className="tabular-nums">{c.opened}</TableCell><TableCell align="end" className="tabular-nums">{c.finished}</TableCell></TableRow>)}</TableBody>
                </Table>
              </CollapsiblePanel>
            </Collapsible>
          </>
        )}
      </Section>

      <div className="grid gap-6 sm:grid-cols-2">
        <Section title="What tickets are about">
          {a.kinds.length ? <Bars rows={a.kinds.map((k) => ({ name: KIND[k.kind], count: k.count }))} /> : <Nothing>No tickets in this period.</Nothing>}
        </Section>
        <Section title="Apps people asked for">
          {a.apps.length ? <Bars rows={a.apps} /> : <Nothing>Nobody asked for an app in this period.</Nothing>}
        </Section>
      </div>
      <Section title="Help articles the agent used most">
        {a.articles.length ? <Bars rows={a.articles.map((x) => ({ ...x, href: x.id ? `/articles/${x.id}` : undefined }))} /> : <Nothing>The agent used no help articles in this period.</Nothing>}
        {a.articles.length > 0 && <Note>The number of chats each article came up in. If many people ask about one thing, look for what causes it.</Note>}
      </Section>

      <Collapsible>
        <CollapsibleTrigger>How these are counted</CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="m-0 flex flex-col gap-2 pl-5 text-small text-ink-2">
            <li>Days are whole days in the company&apos;s time zone ({a.zone.replaceAll("_", " ")}), today included.</li>
            <li>A chat counts once for each day it was used.</li>
            <li>“Finished by the agent alone” means it looked something up or did something, nobody marked the answer as bad, and the person had no ticket opened during the chat or in the 24 hours after it. It can&apos;t prove that the problem is gone.</li>
            <li>“Problems fixed without IT” counts only when the person said a check fixed it, and they had no ticket opened in the 24 hours after. The same problem again within a day counts once.</li>
            <li>“Couldn&apos;t help” means there was no answer, no matching help article, an answer marked as bad, or checks that didn&apos;t help.</li>
            <li>Tickets opened includes the ones still waiting for a manager. Finished leaves out cancelled tickets and ones a manager refused.</li>
            <li>Time to finish counts working hours from when IT got the ticket, without time on hold. Tickets from before time limits began are left out.</li>
            <li>The cost is the price the AI service gave for each call, in US dollars. Calls that failed without a price aren&apos;t in it.{ai.articles > 0 && ` ${sayUsd(ai.articles)} of it went on preparing help articles.`}</li>
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-3"><h2 className="font-heading">{title}</h2>{children}</section>;
}
const Nothing = ({ children }: { children: React.ReactNode }) => <Card empty><CardText>{children}</CardText></Card>;
const Note = ({ children }: { children: React.ReactNode }) => <p className="m-0 text-caption text-ink-3">{children}</p>;

/** One bar for each line, all measured against the longest. The number is always written, so nothing hides behind a hover. */
function Bars({ rows }: { rows: { name: string; count: number; href?: string }[] }) {
  const top = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card>
      <CardBody>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {rows.map((r) => (
            <li key={r.name} className="flex flex-col gap-1">
              <div className="flex justify-between gap-3 text-small"><span className="min-w-0 break-words">{r.href ? <Link href={r.href} className={TEXT_LINK}>{r.name}</Link> : r.name}</span><span className="font-heading tabular-nums">{n(r.count)}</span></div>
              <div aria-hidden className="h-2">{r.count > 0 && <div className="h-full rounded-r-[4px] bg-chart-1" style={{ width: `${(r.count / top) * 100}%` }} />}</div>
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}
