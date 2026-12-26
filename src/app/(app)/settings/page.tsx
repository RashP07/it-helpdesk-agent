import { Suspense } from "react";
import Link from "next/link";
import { Badge, KeyValue, KeyValueItem } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import { localTime, sayDay } from "@/lib/days";
import type { Risk } from "@/lib/domain";
import { JOBS, type JobName } from "@/lib/jobs/names";
import { DEFAULT_LIMITS } from "@/lib/ticket-clock";
import { DEFAULT_HOURS, sayTime } from "@/lib/work-time";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { TEXT_LINK } from "../people";
import { Holidays, Limits, WorkHours } from "./hours";
import { Admins, Apps, BackupApprover, HrKey, NameList, TimeZone } from "./forms";

export default function SettingsPage() {
  return (
    <PageShell title="Settings">
      <Suspense fallback={<Loading />}>
        <Content />
      </Suspense>
    </PageShell>
  );
}

const count = (n: number) => (n === 1 ? "1 person" : `${n} people`);

async function Content() {
  const { user, allowed } = await requirePage("settings");
  if (!allowed) return <NoAccess page="Settings" role={user.role} />;

  const db = dbFor(user.org.id);
  const [inDepartment, inOffice, admins, setup, offices, departments, apps, hrKey, lastEvent, jobs, holidays] = await Promise.all([
    db.employee.groupBy({ by: ["departmentId"], where: { active: true }, _count: true }),
    db.employee.groupBy({ by: ["location"], where: { active: true }, _count: true }),
    db.employee.findMany({ where: { active: true, orgAdmin: true }, orderBy: { name: "asc" }, select: { id: true, name: true, title: true } }),
    db.companySetup.findFirst({ include: { backupApprover: { select: { id: true, name: true, title: true } } } }),
    db.office.findMany({ orderBy: { name: "asc" } }),
    db.department.findMany({ orderBy: { name: "asc" } }),
    db.app.findMany({ include: { departments: true }, orderBy: { name: "asc" } }),
    db.hrKey.findFirst({ include: { createdBy: { select: { name: true } } } }),
    db.hrEvent.findFirst({ orderBy: { createdAt: "desc" } }),
    db.job.findMany(),
    db.holiday.findMany({ orderBy: { day: "asc" } }),
  ]);
  const zone = setup?.timeZone ?? "UTC";
  const { today, hour } = localTime(zone);
  const work = setup ?? DEFAULT_HOURS;
  const limits = setup
    ? { urgent: setup.hoursUrgent, high: setup.hoursHigh, medium: setup.hoursMedium, low: setup.hoursLow, allHours: setup.urgentAllHours }
    : { urgent: DEFAULT_LIMITS.URGENT, high: DEFAULT_LIMITS.HIGH, medium: DEFAULT_LIMITS.MEDIUM, low: DEFAULT_LIMITS.LOW, allHours: DEFAULT_LIMITS.allHours };
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const depts = departments.map((d) => ({ id: d.id, name: d.name, note: count(inDepartment.find((g) => g.departmentId === d.id)?._count ?? 0) }));

  return (
    <>
      <p className="m-0 text-ink-2">How {user.org.name} is set up. Only company admins see this page, and every change goes in the audit log.</p>
      <Section title="Apps and rules" lead="Which apps people can ask for, and who has to say yes.">
        <Apps
          departments={depts}
          apps={apps.map((a) => ({ id: a.id, name: a.name, description: a.description, risk: a.risk as Risk, allStaff: a.allStaff, needsInstall: a.needsInstall, departmentIds: a.departments.map((d) => d.departmentId) }))}
        />
      </Section>
      <Section title="Departments" lead="App rules can be limited to a department.">
        <NameList kind="department" items={depts} />
      </Section>
      <Section title="Offices" lead="Where people work. An office in another country can have its own time zone.">
        <NameList kind="office" items={offices.map((o) => ({ id: o.id, name: o.name, timeZone: o.timeZone, note: count(inOffice.find((g) => g.location === o.id)?._count ?? 0) }))} />
      </Section>
      <Section title="Company admins" lead="They can change this page and invite people. It's separate from being an IT admin.">
        <Admins
          me={user.id}
          admins={admins.map((p) => ({ id: p.id, name: p.name, note: p.title }))}
        />
      </Section>
      <Section title="Backup approver" lead="Decides requests from people who have no manager, such as you. Never their own. Without one, an IT admin decides.">
        <BackupApprover current={setup?.backupApprover ? { id: setup.backupApprover.id, name: setup.backupApprover.name, note: setup.backupApprover.title } : null} />
      </Section>
      <Section title="Time zone" lead="Decides when a first day begins and a last day is over, and what time your working hours are.">
        <TimeZone key={zone} current={zone} now={`${sayDay(today)}, after ${String(hour).padStart(2, "0")}:00`} />
      </Section>
      <Section title="Working hours" lead="When IT works. Time limits only count these hours, and reminders only go out then.">
        <WorkHours key={`${work.workDays} ${work.workFrom} ${work.workUntil}`} days={work.workDays.split(",").map(Number)} from={sayTime(work.workFrom)} until={sayTime(work.workUntil % 1440)} />
      </Section>
      <Section title="Holidays" lead="Days nobody works. They don't count towards time limits or waiting requests.">
        <Holidays
          coming={holidays.filter((h) => h.day >= today).map((h) => ({ id: h.id, name: h.name, day: sayDay(h.day), weekday: h.day.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }) }))}
          past={holidays.filter((h) => h.day < today).length}
        />
      </Section>
      <Section title="Time limits for tickets" lead="How many working hours IT has to finish a ticket. IT gets a warning when three quarters of the time is gone.">
        <Limits key={JSON.stringify(limits)} current={limits} />
      </Section>
      <Section title="What the app does by itself" lead="These run in the background. If the server was off, they catch up when it's back.">
        <KeyValue layout="stack">
          {(Object.keys(JOBS) as JobName[]).map((name) => {
            const job = jobs.find((j) => j.name === name);
            return (
              <KeyValueItem key={name} label={JOBS[name].label}>
                <span className="flex flex-wrap items-center gap-2">
                  {job?.lastRunAt ? `Last run ${job.lastRunAt.toISOString().slice(0, 16).replace("T", " ")} UTC` : "Hasn't run yet"}
                  {job?.problem && <Badge tone="warning">{job.problem}</Badge>}
                </span>
              </KeyValueItem>
            );
          })}
        </KeyValue>
        <p className="m-0 text-small"><Link className={TEXT_LINK} href="/settings/emails">See the emails it wrote</Link></p>
      </Section>
      <Section title="HR system" lead="Your HR system can tell this app when someone joins, changes job or leaves. It can't make anyone an IT admin.">
        <HrKey made={hrKey && `Made by ${hrKey.createdBy.name} on ${day(hrKey.createdAt)}. ${lastEvent ? `Last event: ${day(lastEvent.createdAt)}.` : "No events yet."}`} />
      </Section>
    </>
  );
}

function Section({ title, lead, children }: { title: string; lead: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-h2 font-heading">{title}</h2>
        <p className="m-0 text-small text-ink-2">{lead}</p>
      </div>
      {children}
    </section>
  );
}
