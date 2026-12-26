// First days and last days. The rules of joining and leaving are in jml.ts; this finds who's due.

import type { CurrentUser } from "@/lib/auth/load-user";
import { addDays, sayDay, todayFor } from "@/lib/days";
import { dbFor, type OrgTx } from "@/lib/db";
import { greet, writeEmails } from "@/lib/email";
import { applyEnd, applyStart, planEnd, planStart, schedule } from "@/lib/jml";
import { remindOnce } from "./reminders";

const AT_ONCE = 200; // the rest follow in the next run
const NOTICE_DAYS = 7;

export async function runDates(org: CurrentUser["org"], now = new Date()) {
  const db = dbFor(org.id);
  const today = await todayFor(db, now);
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
  const ending = await db.employee.findMany({ where: { active: true, endsOn: { lt: today } }, orderBy: { endsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true } });
  for (const e of ending) await one(e, `end-failed:${e.id}`, planEnd, applyEnd, "should have been offboarded after their last day");

  const starting = await db.employee.findMany({ where: { active: false, startsOn: { lte: today } }, orderBy: { startsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true } });
  for (const e of starting) {
    if (await one(e, `start-failed:${e.id}`, planStart, applyStart, "should have started")) {
      await tellAdmins(db, `${e.name} started. They can't sign in until you invite them: open their page, or use Invite people.`, e.id);
    }
  }

  // A week's notice, so nobody loses access because a contract was renewed and the date wasn't.
  const soon = await db.employee.findMany({ where: { active: true, endsOn: { gte: today, lte: addDays(today, NOTICE_DAYS) } }, orderBy: { endsOn: "asc" }, take: AT_ONCE, select: { id: true, name: true, endsOn: true } });
  for (const e of soon) {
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
