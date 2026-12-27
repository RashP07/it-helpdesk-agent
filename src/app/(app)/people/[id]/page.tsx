import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Callout, Card, KeyValue, KeyValueItem } from "@/components";
import { dbFor, type OrgDb } from "@/lib/db";
import { whyHas } from "@/lib/audit-view";
import { requirePage } from "@/lib/auth/current-user";
import { isoDay, waitingFor, withStandIn } from "@/lib/cover";
import { sayDay, todayFor } from "@/lib/days";
import type { Role } from "@/lib/domain";
import { APPROVER_ROLES } from "@/lib/permissions";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { RoleBadge, TEXT_LINK } from "../../people";
import { formOptions } from "../options";
import { MoveForm } from "../move-form";
import { LeaveButton } from "../leave-button";
import { LastDay } from "../last-day";
import { JoinForm } from "../join-form";
import { DetailsForm, PersonApps } from "../person-forms";
import { StandInCard } from "../../stand-in-card";
import { SignInCard, type SignInState } from "../sign-in-card";

type Props = { params: Promise<{ id: string }> };

export default function PersonPage({ params }: Props) {
  return (
    <Suspense fallback={<PageShell title="Person"><Loading /></PageShell>}>
      <PersonContent params={params} />
    </Suspense>
  );
}

async function PersonContent({ params }: Props) {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <PageShell title="Person"><NoAccess page="People" role={user.role} /></PageShell>;

  const { id } = await params;
  const db = dbFor(user.org.id); // someone in another company is a 404
  const p = await db.employee.findUnique({
    where: { id },
    include: {
      department: true,
      manager: { select: { id: true, name: true, title: true } },
      standIn: { select: { name: true } },
      reports: { where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, title: true } },
      grants: { include: { app: true }, orderBy: { app: { name: "asc" } } },
      approvalsRequested: { where: { status: "PENDING" }, include: { app: true, approver: withStandIn } },
      devices: true,
      account: true,
      invite: true,
      roleHistory: { orderBy: { effectiveAt: "desc" }, take: 20, include: { changedBy: { select: { name: true } } } },
    },
  });
  if (!p) notFound();
  const self = p.id === user.id;
  const coming = !p.active ? p.startsOn : null;
  const office = await db.office.findFirst({ where: { id: p.location } });
  const signIn: SignInState = p.account
    ? { kind: "connected", email: p.account.email, via: p.account.issuer.includes("google") ? "Google" : p.account.issuer.includes("microsoft") ? "Microsoft" : null }
    : p.invite && p.invite.expiresAt > new Date() ? { kind: "invited", until: p.invite.expiresAt.toISOString().slice(0, 10) } : { kind: "none" };
  const options = self ? null : await formOptions(user);
  const apps = p.active ? await db.app.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, risk: true } }) : [];
  const has = new Set(p.grants.map((g) => g.appId));
  const asked = p.grants.flatMap((g) => whyHas(g.source).request ?? []);
  const real = new Set((await db.approval.findMany({ where: { id: { in: asked } }, select: { id: true } })).map((a) => a.id));
  // Someone's place while they're away: only for people who decide requests.
  const cover = p.standIn && p.standInFrom && p.standInUntil && p.standInUntil >= (await todayFor(db)) ? { name: p.standIn.name, from: isoDay(p.standInFrom), until: isoDay(p.standInUntil) } : null;

  return (
    <PageShell title={p.name}>
      <div className="-mt-4 flex flex-wrap items-center gap-2 text-ink-2">
        <span>{p.title}</span>·<span>{p.department.name}</span>
        <RoleBadge role={p.role as Role} />
        {p.orgAdmin && <Badge tone="live">Company admin</Badge>}
        {coming ? <Badge tone="info">Starts {sayDay(coming)}</Badge> : !p.active && <Badge tone="danger">Left</Badge>}
        {!self && p.endsOn && <Badge tone="warning">Last day {sayDay(p.endsOn)}</Badge>}
      </div>

      <Card className="px-4">
        <KeyValue>
          <KeyValueItem label="Email" mono>{p.email}</KeyValueItem>
          <KeyValueItem label="Location">{office?.name ?? p.location}</KeyValueItem>
          <KeyValueItem label="Manager">
            {p.manager ? <Link className={TEXT_LINK} href={`/people/${p.manager.id}`}>{p.manager.name}</Link> : "No manager"}
          </KeyValueItem>
          <KeyValueItem label="Team">
            {p.reports.length ? p.reports.map((r, i) => (
              <span key={r.id}>{i > 0 && ", "}<Link className={TEXT_LINK} href={`/people/${r.id}`}>{r.name}</Link></span>
            )) : "No reports"}
          </KeyValueItem>
          <KeyValueItem label="Employee number">{p.employeeNumber ?? "Not set"}</KeyValueItem>
          <KeyValueItem label="Waiting requests">
            {p.approvalsRequested.length ? p.approvalsRequested.map((a) => `${a.app.name} (with ${waitingFor(a.approver)})`).join(", ") : "None"}
          </KeyValueItem>
          <KeyValueItem label="Devices">{p.devices.map((d) => `${d.model} (${d.serial})`).join(", ") || "None"}</KeyValueItem>
        </KeyValue>
      </Card>

      {p.active && !self && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">Sign-in</h2>
          <SignInCard employeeId={p.id} name={p.name} state={signIn} canReset={user.orgAdmin} />
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">Name and email</h2>
        <DetailsForm key={`${p.name}|${p.email}|${p.employeeNumber}`} person={{ id: p.id, name: p.name, email: p.email, employeeNumber: p.employeeNumber }} connected={!!p.account} />
      </section>

      {p.active && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">Apps</h2>
          <p className="m-0 text-small text-ink-2">What they have now. Record an app here only if they had it before you started using this system: it skips the approval.</p>
          <PersonApps employeeId={p.id} has={p.grants.map((g) => { const why = whyHas(g.source); return { id: g.app.id, name: g.app.name, risk: g.app.risk, why: why.text, story: why.request && real.has(why.request) ? `/audit/story?request=${why.request}` : undefined }; })} others={apps.filter((a) => !has.has(a.id))} />
        </section>
      )}

      {p.active && APPROVER_ROLES.includes(p.role as Role) && (
        <section className="flex flex-col gap-3">
          <h2 className="font-heading">When they&apos;re away</h2>
          <p className="m-0 text-small text-ink-2">Someone who can decide their team&apos;s requests on those days.</p>
          <StandInCard employeeId={p.id} who={p.name} current={cover} today={isoDay(new Date())} />
        </section>
      )}

      <History db={db} rows={p.roleHistory} />
      <p className="m-0 text-small"><Link className={TEXT_LINK} href={`/audit?person=${encodeURIComponent(p.id)}`}>Everything in the audit log about {p.name}</Link></p>

      {coming ? (
        <>
          <Callout tone="info" title={`${p.name} starts on ${sayDay(coming)}`}>Until then they can&apos;t sign in and have no access. On that day they get their starter apps automatically. They can sign in with their work email from then on.</Callout>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Change the plan</h2>
            <p className="m-0 text-small text-ink-2">A new first day, job or manager. Clear the first day to let them start now.</p>
            <JoinForm
              key={`${+coming}|${p.endsOn}|${p.title}`}
              options={options!}
              rejoin={{
                id: p.id, name: p.name, email: p.email, title: p.title, departmentId: p.departmentId, location: p.location,
                coming: { startsOn: isoDay(coming), endsOn: p.endsOn ? isoDay(p.endsOn) : "", role: p.role as Role, manager: p.manager && { value: p.manager.id, label: p.manager.name, meta: p.manager.title } },
              }}
            />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Not joining after all</h2>
            <div><LeaveButton employeeId={p.id} name={p.name} coming /></div>
          </section>
        </>
      ) : !p.active ? (
        <>
          <Callout tone="neutral" title={`${p.name} has left`}>Their sign-in is blocked and their access was removed.</Callout>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Rejoin</h2>
            <p className="m-0 text-small text-ink-2">If they come back, this record is used again with its history, and they get the starter apps of their new department. If someone new has the same email, change the email above first and add them as a new joiner.</p>
            <JoinForm options={options!} rejoin={{ id: p.id, name: p.name, email: p.email, title: p.title, departmentId: p.departmentId, location: p.location }} />
          </section>
        </>
      ) : self ? (
        <Callout tone="info" title="This is you">You can&apos;t change your own job or offboard yourself. Ask another IT admin.</Callout>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Change job</h2>
            <p className="m-0 text-small text-ink-2">New title, role, department or manager. Promote someone to manager to give them a team and the Approvals page.</p>
            <MoveForm
              person={{ id: p.id, name: p.name, title: p.title, role: p.role as Role, departmentId: p.departmentId, manager: p.manager && { value: p.manager.id, label: p.manager.name, meta: p.manager.title }, location: p.location, reportIds: p.reports.map((r) => r.id) }}
              options={options!}
            />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Last day</h2>
            <LastDay key={String(p.endsOn)} employeeId={p.id} name={p.name} current={p.endsOn && { day: isoDay(p.endsOn), said: sayDay(p.endsOn) }} />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-heading">Offboard</h2>
            <p className="m-0 text-small text-ink-2">When someone leaves the company today. You&apos;ll see everything that changes first.</p>
            <div><LeaveButton employeeId={p.id} name={p.name} /></div>
          </section>
        </>
      )}
    </PageShell>
  );
}

type HistoryRow = {
  id: string; event: string; effectiveAt: Date; source: string; changedBy: { name: string } | null;
  oldTitle: string | null; newTitle: string | null; oldRole: string | null; newRole: string | null;
  oldDepartmentId: string | null; newDepartmentId: string | null; oldManagerId: string | null; newManagerId: string | null;
  oldLocation: string | null; newLocation: string | null;
};

const ROLE_NAME: Record<string, string> = { EMPLOYEE: "Employee", MANAGER: "Manager", IT_ADMIN: "IT admin" };

/** Job history, newest first: what changed, when, and who changed it. */
async function History({ db, rows }: { db: OrgDb; rows: HistoryRow[] }) {
  if (!rows.length) return null;
  const ids = [...new Set(rows.flatMap((r) => [r.oldManagerId, r.newManagerId]).filter(Boolean))] as string[];
  const [people, depts, offices] = await Promise.all([
    db.employee.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    db.department.findMany(),
    db.office.findMany(),
  ]);
  const person = (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? "someone" : "no manager");
  const dept = (id: string | null) => depts.find((d) => d.id === id)?.name ?? id ?? "";
  const loc = (l: string | null) => (l ? offices.find((o) => o.id === l)?.name ?? l : "");

  function lines(r: HistoryRow) {
    if (r.event === "JOINED") return [`Joined as ${r.newTitle} (${ROLE_NAME[r.newRole ?? ""] ?? r.newRole}) in ${dept(r.newDepartmentId)}, ${loc(r.newLocation)}`];
    if (r.event === "REJOINED") return [`Came back as ${r.newTitle} (${ROLE_NAME[r.newRole ?? ""] ?? r.newRole}) in ${dept(r.newDepartmentId)}, ${loc(r.newLocation)}`];
    if (r.event === "ADDED") return [`Added from an uploaded list: ${r.newTitle} in ${dept(r.newDepartmentId)}, ${loc(r.newLocation)}`];
    if (r.event === "LEFT") return ["Left the company"];
    if (r.event === "CANCELLED") return ["Was going to join, but didn't start"];
    const out: string[] = [];
    if (r.oldTitle !== r.newTitle) out.push(`Title: ${r.oldTitle} → ${r.newTitle}`);
    if (r.oldRole !== r.newRole) out.push(`Role: ${ROLE_NAME[r.oldRole ?? ""]} → ${ROLE_NAME[r.newRole ?? ""]}`);
    if (r.oldDepartmentId !== r.newDepartmentId) out.push(`Department: ${dept(r.oldDepartmentId)} → ${dept(r.newDepartmentId)}`);
    if (r.oldManagerId !== r.newManagerId) out.push(`Manager: ${person(r.oldManagerId)} → ${person(r.newManagerId)}`);
    if (r.oldLocation !== r.newLocation) out.push(`Location: ${loc(r.oldLocation)} → ${loc(r.newLocation)}`);
    return out.length ? out : ["Details updated"];
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-heading">Job history</h2>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((r) => (
          <li key={r.id} className="border-s-2 border-line ps-3">
            <p className="m-0 text-caption text-ink-3">
              {r.effectiveAt.toISOString().slice(0, 10)} · {r.source === "HR_SYNC" ? "from HR" : r.source === "SCHEDULE" ? "by itself, on the date" : `by ${r.changedBy?.name ?? "IT"}`}
            </p>
            {lines(r).map((l) => <p key={l} className="m-0 text-small">{l}</p>)}
          </li>
        ))}
      </ol>
    </section>
  );
}
