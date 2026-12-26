// Time limits on tickets. Tells IT before a ticket's time runs out, and once more when it has.
//
// Whoever works on the ticket gets the warning; if nobody does, every IT admin. When it's late, all of them.
// Said once for each due time, so it doesn't matter how often this runs or how late.

import { appUrl } from "@/lib/auth/app-url";
import type { CurrentUser } from "@/lib/auth/load-user";
import { addDays, localTime } from "@/lib/days";
import { dbFor, everyRow } from "@/lib/db";
import { emailOn, greet, writeEmails } from "@/lib/email";
import { countsAllHours, isStopped, loadRules, startClock, STILL_OPEN } from "@/lib/ticket-clock";
import { isOpen, sayMoment, workingDaysBetween } from "@/lib/work-time";
import { remindOnce, some } from "./reminders";

export const HOLD_DAYS = 5; // working days on hold before asking whether it still has to wait

export async function warnTickets(org: CurrentUser["org"], now = new Date()) {
  const db = dbFor(org.id);
  const rules = await loadRules(db);

  // Tickets from before there were time limits start counting now: nobody is late for a promise they never made.
  const old = await db.ticket.findMany({ where: { status: { in: STILL_OPEN }, clockFrom: null }, orderBy: { number: "asc" }, take: 500 });
  for (const t of old) await db.ticket.updateMany({ where: { id: t.id, clockFrom: null, priority: t.priority }, data: startClock(rules, t, now) });

  const open = isOpen(rules.hours, now);
  const { today } = localTime(rules.hours.zone, now);
  const tickets = await everyRow((p) => db.ticket.findMany({
    where: { status: { in: STILL_OPEN }, OR: [{ warnAt: { lte: now } }, { dueAt: { lte: now } }, { pausedAt: { lte: addDays(now, -HOLD_DAYS) } }] },
    include: { requester: { select: { name: true } }, assignee: { select: { id: true, name: true, active: true, role: true } } },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }], ...p,
  }));
  type Due = { t: (typeof tickets)[number]; kind: "late" | "soon" | "hold"; key: string; line: string };
  const due = tickets.flatMap((t): Due[] => {
    // At night only for tickets that count at night. The rest wait for the morning.
    if (!open && !countsAllHours(rules, t.priority)) return [];
    const what = `#${t.number} (${t.priority.toLowerCase()}) for ${t.requester.name}`; // not the title: an employee typed it
    if (isStopped(t)) {
      return workingDaysBetween(rules.hours, localTime(rules.hours.zone, t.pausedAt!).today, today) >= HOLD_DAYS
        ? [{ t, kind: "hold", key: `hold:${t.id}:${+t.pausedAt!}`, line: `${what}, on hold since ${sayMoment(rules.hours.zone, t.pausedAt!)}` }] : [];
    }
    if (!t.dueAt) return [];
    const late = t.dueAt <= now;
    if (!late && !(t.warnAt && t.warnAt <= now)) return [];
    return [{ t, kind: late ? "late" : "soon", key: `${late ? "late" : "soon"}:${t.id}:${+t.dueAt}`, line: `${what}, due ${sayMoment(rules.hours.zone, t.dueAt)}` }];
  });
  if (!due.length) return;

  await db.$transaction(async (tx) => {
    const admins = await tx.employee.findMany({ where: { role: "IT_ADMIN", active: true }, select: { id: true, name: true } });
    const said = new Set<string>();
    for (let i = 0; i < due.length; i += 400) for (const r of await tx.reminder.findMany({ where: { key: { in: due.slice(i, i + 400).map((d) => d.key) } }, select: { key: true } })) said.add(r.key);

    const digest = new Map<string, { name: string; late: string[]; soon: string[]; hold: string[] }>();
    for (const { t, kind, key, line } of due) {
      if (said.has(key)) continue;
      // Finished, changed or put on hold since we looked.
      if (!(await tx.ticket.count({ where: { id: t.id, status: { in: STILL_OPEN }, dueAt: t.dueAt, pausedAt: t.pausedAt } }))) continue;
      const mine = t.assignee?.active && t.assignee.role === "IT_ADMIN" ? [t.assignee] : [];
      const to = kind === "late" || !mine.length ? admins : mine;
      if (!to.length || !(await remindOnce(tx, key, { now, everyMs: 0, max: 1 }))) continue;
      for (const p of to) {
        const d = digest.get(p.id) ?? { name: p.name, late: [], soon: [], hold: [] };
        d[kind].push(line);
        digest.set(p.id, d);
      }
    }
    const people = [...digest].map(([id, d]) => {
      const parts = [
        { title: d.late.length === 1 ? "1 ticket is late" : `${d.late.length} tickets are late`, lines: d.late },
        { title: d.soon.length === 1 ? "1 ticket is due soon" : `${d.soon.length} tickets are due soon`, lines: d.soon },
        { title: d.hold.length === 1 ? "1 ticket is still on hold" : `${d.hold.length} tickets are still on hold`, lines: d.hold },
      ].filter((p) => p.lines.length);
      return { id, name: d.name, parts };
    });
    await tx.notification.createMany({ data: people.map((p) => ({ employeeId: p.id, text: `${p.parts.map((x) => `${x.title}: ${some(x.lines, 5, "; ")}`).join(". ")}. Open Tickets to see ${p.parts.length === 1 && p.parts[0].lines.length === 1 ? "it" : "them"}.`.slice(0, 1000) })) });
    if (emailOn()) {
      const url = `${appUrl(null)}/tickets`;
      await writeEmails(tx, people.map((p) => ({
        employeeId: p.id, kind: "TICKET_TIMES" as const, subject: p.parts.map((x) => x.title).join(", "),
        body: [greet(p.name), "", ...p.parts.flatMap((x) => [`${x.title}:`, "", ...x.lines.slice(0, 50).map((l) => `- ${l}`), ...(x.lines.length > 50 ? [`- and ${x.lines.length - 50} more`] : []), ""]), `See them here: ${url}`].join("\n"),
      })));
    }
  }, { timeout: 60_000 });
}
