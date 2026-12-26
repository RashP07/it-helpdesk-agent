// First days and last days. The rules of joining and leaving are in jml.ts; this finds who's due.

import type { CurrentUser } from "@/lib/auth/load-user";
import { addDays, localTime, sayDay, zoneOf } from "@/lib/days";
import { dbFor, type OrgTx } from "@/lib/db";
import { greet, writeEmails } from "@/lib/email";
import { applyEnd, applyStart, planEnd, planStart, schedule } from "@/lib/jml";
import { remindOnce } from "./reminders";

const AT_ONCE = 200; // the rest follow in the next run
const NOTICE_DAYS = 7;

export async function runDates(org: CurrentUser["org"], now = new Date()) {
  const db = dbFor(org.id);
  // It can be tomorrow already at one office and still today at another. Each person goes by their own office.
  const [company, offices] = await Promise.all([zoneOf(db), db.office.findMany({ select: { id: true, timeZone: true } })]);
  const days = new Map(offices.map((o) => [o.id, localTime(o.timeZone ?? company, now).today]));
  const todayOf = (e: { location: string }) => days.get(e.location) ?? localTime(company, now).today;
  const latest = new Date(Math.max(+localTime(company, now).today, ...[...days.values()].map(Number)));
  let broken = 0;
  const one = async (e: { id: string; name: string }, key: string, plan: typeof planStart, act: typeof applyStart, what: string) => {
    try {
      // Looked at first without trying, or the audit log would get a refusal every five minutes.
      const { errors } = await plan(db, schedule(org), e.id);
      if (!errors.length) return (await act(org, e.id)).ok;
      // For example, they became the last IT admin since. An admin has to sort it out, so they're told once a day.
      await db.$transaction(async (tx) => {
        if (await remindOnce(tx, key, { now, everyMs: 23 * 36e5, max: 30 })) await tellAdmins(tx, `${e.name} ${what}, but that couldn't be done: ${errors.join(" ")}`, e.id);
      });
    } catch (err) {
      broken++; // the others still get their turn
      console.error("[jobs] DATES", err instanceof Error ? err.message : err);
    }
    return false;
  };

  // Last days first: someone's place may be needed by the person who starts.
  const ending = await db.employee.findMany({ where: { active: true, endsOn: { lt: latest } }, orderBy: { endsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true, location: true, endsOn: true } });
  for (const e of ending) if (e.endsOn! < todayOf(e)) await one(e, `end-failed:${e.id}`, planEnd, applyEnd, "should have been offboarded after their last day");

  const starting = await db.employee.findMany({ where: { active: false, startsOn: { lte: latest } }, orderBy: { startsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true, location: true, startsOn: true } });
  for (const e of starting) {
    if (e.startsOn! <= todayOf(e) && await one(e, `start-failed:${e.id}`, planStart, applyStart, "should have started")) {
      await tellAdmins(db, `${e.name} started. They can't sign in until you invite them: open their page, or use Invite people.`, e.id);
    }
  }

  // A week's notice, so nobody loses access because a contract was renewed and the date wasn't.
  const soon = await db.employee.findMany({ where: { active: true, endsOn: { gte: addDays(latest, -1), lte: addDays(latest, NOTICE_DAYS) } }, orderBy: { endsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true, location: true, endsOn: true } });
  for (const e of soon) {
    if (e.endsOn! < todayOf(e) || e.endsOn! > addDays(todayOf(e), NOTICE_DAYS)) continue;
    await db.$transaction(async (tx) => {
      // The date is in the key: a new date gets its own notice.
      if (!(await remindOnce(tx, `last-day:${e.id}:${+e.endsOn!}`, { now, everyMs: 0, max: 1 }))) return;
      const text = `${e.name}'s last day is ${sayDay(e.endsOn!)}. After that they're signed out and lose their access. If they're staying longer, change the date on their page.`;
      await tellAdmins(tx, text, e.id, `${e.name}'s last day is ${sayDay(e.endsOn!)}`);
    });
  }
  if (broken) throw new Error(`${broken} people couldn't be handled`);
}

/** Everyone who can open the People page, except the person it's about. With a subject, by email too. */
async function tellAdmins(c: OrgTx, text: string, about: string, subject?: string) {
  const admins = await c.employee.findMany({ where: { active: true, id: { not: about }, OR: [{ role: "IT_ADMIN" }, { orgAdmin: true }] }, select: { id: true, name: true }, take: 50 });
  await c.notification.createMany({ data: admins.map((a) => ({ employeeId: a.id, text: text.slice(0, 1000) })) });
  if (subject) await writeEmails(c, admins.map((a) => ({ employeeId: a.id, kind: "LAST_DAY" as const, subject, body: [greet(a.name), "", text].join("\n") })));
}
