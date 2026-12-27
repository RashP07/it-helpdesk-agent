import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckCircleIcon, CircleDashedIcon, CircleIcon } from "@phosphor-icons/react/dist/ssr";
import { Callout, Card, CardBody, LinkButton, Progress } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { companyOverview } from "@/lib/setup";
import { Loading, PageShell } from "../page-shell";
import { SkipButton } from "./skip-button";

export default function HomePage() {
  return (
    <PageShell title="Home">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

const say = (n: number) => n.toLocaleString("en-IN");

async function Content() {
  const { user, allowed } = await requirePage("home");
  if (!allowed) redirect("/chat");
  const { counts, steps } = await companyOverview(user);
  const it = user.role === "IT_ADMIN";
  const tiles: { label: string; n: number; note?: string; href?: string }[] = [
    { label: "People", n: counts.people, note: `${say(counts.connected)} have signed in`, href: "/people" },
    { label: "Devices", n: counts.devices, note: counts.free ? `${say(counts.free)} with nobody` : undefined, href: "/devices" },
    { label: "Open tickets", n: counts.tickets, note: counts.late ? `${say(counts.late)} late` : "None late", href: it ? "/tickets" : undefined },
    { label: "Waiting for approval", n: counts.waiting, note: "In the whole company" },
    { label: "Help articles", n: counts.articles, href: "/articles" },
  ];
  const settled = steps.filter((s) => s.done || s.skipped).length;
  return (
    <>
      <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <Card key={t.label}>
            <CardBody>
              <dt className="text-caption text-ink-3">{t.href ? <Link className="underline decoration-line-strong underline-offset-2 hover:decoration-ink" href={t.href}>{t.label}</Link> : t.label}</dt>
              <dd className="m-0"><span className="text-h1 tabular-nums">{say(t.n)}</span>{t.note && <div className="text-caption text-ink-3">{t.note}</div>}</dd>
            </CardBody>
          </Card>
        ))}
      </dl>
      {counts.toFix > 0 && (
        <Callout tone="warning" title={`${say(counts.toFix)} ${counts.toFix === 1 ? "thing" : "things"} to fix from your uploads`} action={<LinkButton size="sm" render={<Link href="/people/to-fix" />}>Open the list</LinkButton>}>
          Such as a manager we couldn&apos;t find.
        </Callout>
      )}
      {settled === steps.length ? (
        <Callout tone="success" title="Your company is set up">Everything on the checklist is done or skipped.</Callout>
      ) : (
        <section className="flex flex-col gap-4">
          <div className="flex flex-col gap-3">
            <h2 className="font-heading">Set up {user.org.name}</h2>
            <Progress label="Steps done" value={settled} max={steps.length} hint={`${settled} of ${steps.length}`} />
          </div>
          <Card>
            <ol className="m-0 flex list-none flex-col divide-y divide-line p-0">
              {steps.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className={s.done ? "text-success" : "text-ink-3"}>{s.done ? <CheckCircleIcon size={20} weight="fill" /> : s.skipped ? <CircleDashedIcon size={20} /> : <CircleIcon size={20} />}</span>
                  <div className="min-w-48 flex-1">
                    <p className={s.done || s.skipped ? "m-0 text-ink-3" : "m-0"}>{s.title}<span className="sr-only">{s.done ? " (done)" : s.skipped ? " (skipped)" : " (to do)"}</span></p>
                    {!s.done && !s.skipped && <p className="m-0 text-small text-ink-3">{s.locked ? "A company admin has to do this one." : s.why}</p>}
                    {s.skipped && <p className="m-0 text-small text-ink-3">Skipped</p>}
                  </div>
                  {!s.done && !s.locked && (
                    <div className="flex gap-2">
                      <SkipButton step={s.id} title={s.title} skipped={s.skipped} />
                      {!s.skipped && <LinkButton size="sm" aria-label={`Start: ${s.title}`} render={<Link href={s.href} />}>Start</LinkButton>}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </Card>
        </section>
      )}
    </>
  );
}
