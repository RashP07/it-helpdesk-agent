// Reminders. One message per person with everything in it, during working hours, and never without end.

import { appUrl } from "@/lib/auth/app-url";
import type { CurrentUser } from "@/lib/auth/load-user";
import { standInOf, withStandIn } from "@/lib/cover";
import { DAY_MS, isWeekend, localTime, workingDaysBetween, zoneOf } from "@/lib/days";
import { dbFor, everyRow, type OrgTx } from "@/lib/db";
import { emailOn, greet, inviteEmail, writeEmails } from "@/lib/email";
import { APPROVER_ROLES } from "@/lib/permissions";
import type { Role } from "@/lib/domain";

/** True if this may be said now, and remembers that it was. At most `max` times, at least `everyMs` apart. */
export async function remindOnce(tx: OrgTx, key: string, { now, everyMs, max }: { now: Date; everyMs: number; max: number }) {
  const seen = await tx.reminder.findFirst({ where: { key } });
  if (!seen) {
    await tx.reminder.create({ data: { key, lastAt: now } });
    return true;
  }
  if (seen.count >= max || +now - +seen.lastAt < everyMs) return false;
  return (await tx.reminder.updateMany({ where: { id: seen.id, count: seen.count }, data: { count: { increment: 1 }, lastAt: now } })).count === 1;
}

/** Monday to Friday, 9 to 17, where the company is. */
async function workingHours(c: OrgTx, now: Date) {
  const zone = await zoneOf(c);
  const { today, hour } = localTime(zone, now);
  return { open: !isWeekend(today) && hour >= 9 && hour < 17, today, zone };
}

// ---------------------------------------------------------------- Requests that wait too long

export const WAIT_DAYS = 2; // working days before the first reminder, and between reminders
export const MAX_REMINDERS = 3; // after the last one, the IT admins are told
const REMINDERS_KEPT_DAYS = 400;

type Waiting = { key: string; since: Date; what: string; to: { id: string; name: string }[]; stuckWith: string };

export async function remindWaiting(org: CurrentUser["org"], now = new Date()) {
  const db = dbFor(org.id);
  const { open, today, zone } = await workingHours(db, now);
  if (!open) return;
  await db.reminder.deleteMany({ where: { lastAt: { lt: new Date(+now - REMINDERS_KEPT_DAYS * DAY_MS) } } });

  const [approvals, tickets, itAdmins] = await Promise.all([
    everyRow((p) => db.approval.findMany({ where: { status: "PENDING" }, include: { requester: { select: { name: true } }, app: { select: { name: true } }, approver: withStandIn }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...p })),
    everyRow((p) => db.ticket.findMany({ where: { status: "AWAITING_APPROVAL" }, include: { requester: { select: { name: true } }, approver: withStandIn }, orderBy: { number: "asc" }, ...p })),
    db.employee.findMany({ where: { role: "IT_ADMIN", active: true }, select: { id: true, name: true } }),
  ]);
  /** The person it waits for, or their stand-in while they're away. Never the person who asked. */
  const decider = (a: NonNullable<(typeof tickets)[number]["approver"]>, requesterId: string) => {
    const who = standInOf(a, now) ?? a;
    return [who.id === requesterId ? a : who].filter((p) => p.active && APPROVER_ROLES.includes(p.role as Role) && p.id !== requesterId).map(({ id, name }) => ({ id, name }));
  };
  const waiting: Waiting[] = [];
  for (const a of approvals) {
    const what = `${a.requester.name}: ${a.app.name}`;
    if (a.needsItReview && a.managerApprovedAt) {
      waiting.push({ key: `approval:${a.id}:it`, since: a.managerApprovedAt, what: `${what} (IT review)`, to: itAdmins.filter((p) => p.id !== a.requesterId && p.id !== a.managerApprovedById), stuckWith: "the IT review" });
    } else waiting.push({ key: `approval:${a.id}:${a.approverId}`, since: a.createdAt, what, to: decider(a.approver, a.requesterId), stuckWith: a.approver.name });
  }
  // The title is what an employee typed, so it stays out of emails: a link in it would look like ours.
  for (const t of tickets) if (t.approver) waiting.push({ key: `ticket:${t.id}:${t.approverId}`, since: t.createdAt, what: `${t.requester.name}: ticket #${t.number}`, to: decider(t.approver, t.requesterId), stuckWith: t.approver.name });

  const late = waiting.filter((w) => w.to.length && workingDaysBetween(localTime(zone, w.since).today, today) >= WAIT_DAYS);
  if (!late.length) return;
  await db.$transaction(async (tx) => {
    const seen = new Map((await everyRow((p) => tx.reminder.findMany({ orderBy: { id: "asc" }, ...p }))).map((r) => [r.key, r]));
    const digest = new Map<string, { name: string; lines: string[] }>();
    const stuck: string[] = [];
    for (const w of late) {
      const before = seen.get(w.key);
      if (before && workingDaysBetween(localTime(zone, before.lastAt).today, today) < WAIT_DAYS) continue;
      if (!(await remindOnce(tx, w.key, { now, everyMs: 0, max: MAX_REMINDERS }))) continue;
      const days = workingDaysBetween(localTime(zone, w.since).today, today);
      for (const p of w.to) digest.set(p.id, { name: p.name, lines: [...(digest.get(p.id)?.lines ?? []), `${w.what}, waiting ${days} working days`] });
      if ((before?.count ?? 0) + 1 === MAX_REMINDERS) stuck.push(`${w.what}, with ${w.stuckWith}`);
    }
    const people = [...digest].map(([id, d]) => ({ id, ...d, title: `${d.lines.length} ${d.lines.length === 1 ? "request is" : "requests are"} waiting for your decision` }));
    await tx.notification.createMany({ data: people.map((p) => ({ employeeId: p.id, text: `${p.title}: ${some(p.lines, 5, "; ")}. Open Approvals to decide.` })) });
    if (emailOn()) {
      const url = `${appUrl(null)}/approvals`;
      await writeEmails(tx, people.map((p) => ({ employeeId: p.id, kind: "WAITING_REQUESTS" as const, subject: p.title, body: [greet(p.name), "", `${p.title}:`, "", ...p.lines.slice(0, 50).map((l) => `- ${l}`), ...(p.lines.length > 50 ? [`- and ${p.lines.length - 50} more`] : []), "", `Approve or deny them here: ${url}`].join("\n") })));
    }
    if (stuck.length) {
      const text = `Still not decided after ${MAX_REMINDERS} reminders: ${some(stuck, 5, "; ")}. You can choose a stand-in on that person's page, or change who the person asking reports to.`;
      await tx.notification.createMany({ data: itAdmins.map((a) => ({ employeeId: a.id, text })) });
    }
  }, { timeout: 60_000 });
}
const some = (lines: string[], n: number, sep: string) => lines.slice(0, n).join(sep) + (lines.length > n ? `${sep}and ${lines.length - n} more` : "");

// ---------------------------------------------------------------- Invites nobody used

const REMIND_AFTER = 3 * DAY_MS;
const MAX_INVITE_REMINDERS = 2;

/**
 * Three days after an emailed invite, and three days after that. Only while the emailed link is still the
 * newest one: a link made by hand since, or a sign-in that an admin reset, must not be replaced by itself.
 */
export async function remindInvited(org: CurrentUser["org"], now = new Date()) {
  if (!emailOn()) return;
  const db = dbFor(org.id);
  if (!(await workingHours(db, now)).open) return;
  const people = await everyRow((p) => db.employee.findMany({
    where: { active: true, account: { is: null }, invite: { isNot: null }, emails: { some: { kind: "INVITE" } } },
    include: { invite: { include: { createdBy: true } }, emails: { where: { kind: { in: ["INVITE", "INVITE_REMINDER"] } }, orderBy: { createdAt: "desc" }, take: 10 } },
    orderBy: { id: "asc" }, ...p,
  }));
  const due = people.filter((p) => {
    const [last] = p.emails;
    const reminders = p.emails.findIndex((e) => e.kind === "INVITE"); // how many came after the last real invite
    return last.sentAt && (last.status === "SENT" || last.status === "TEST") && +now - +last.sentAt >= REMIND_AFTER
      && reminders >= 0 && reminders < MAX_INVITE_REMINDERS && +p.invite!.createdAt === +last.sentAt; // the link in that email is still their link
  });
  await db.$transaction((tx) => writeEmails(tx, due.map((p) => ({ employeeId: p.id, kind: "INVITE_REMINDER" as const, askedById: p.invite!.createdById, ...inviteEmail(org.name, p, p.invite!.createdBy.name, true) }))));
}
