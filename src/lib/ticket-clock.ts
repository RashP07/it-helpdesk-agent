// A ticket's time limit: when IT should be done with it.
//
//   starts   when IT gets the ticket. Waiting for the manager's yes doesn't count against IT.
//   counts   the company's working hours (work-time.ts). Urgent tickets can count every hour.
//   stops    while the ticket is on hold, for example waiting for a delivery.
//   ends     at dueAt. If it's needed by a day (a new joiner's laptop), that's when that day opens instead.
//
// dueAt is saved, so finished tickets keep the promise that was made then. When the hours, holidays or limits
// change, open tickets are worked out again (resetClocks).

import { everyRow, type OrgTx } from "@/lib/db";
import { TICKET_PRIORITIES, type TicketPriority } from "@/lib/domain";
import { addWorking, dayLength, loadHours, opensBefore, opensOn, workingMins, type Hours } from "@/lib/work-time";

/** With IT: approved, or never needed approval. */
export const STILL_OPEN = ["OPEN", "IN_PROGRESS"];
/** Closed by someone in IT. Not cancelled, and not refused by the manager before IT saw it. */
export const ANSWERED_BY_IT = { status: { in: ["RESOLVED", "CLOSED"] }, OR: [{ closedAs: null }, { closedAs: { in: ["DENIED_BY_IT", "NOT_DONE"] } }] };

export type Limits = Record<TicketPriority, number | null> & { allHours: boolean };
export const DEFAULT_LIMITS: Limits = { URGENT: 4, HIGH: 8, MEDIUM: 24, LOW: 40, allHours: false };
const WARN_AT = 0.75; // of the limit
const WARN_DAYS = 2; // working days before the day it's needed

export type Rules = { hours: Hours; limits: Limits };
export async function loadRules(c: OrgTx): Promise<Rules> {
  const [hours, s] = await Promise.all([loadHours(c), c.companySetup.findFirst()]);
  return { hours, limits: s ? { URGENT: s.hoursUrgent, HIGH: s.hoursHigh, MEDIUM: s.hoursMedium, LOW: s.hoursLow, allHours: s.urgentAllHours } : DEFAULT_LIMITS };
}

type Clock = { priority: string; clockFrom: Date; pausedMins?: number; pausedAll?: number; neededBy?: Date | null };
export const countsAllHours = (r: Rules, priority: string) => priority === "URGENT" && r.limits.allHours;

/** When it's due, and when to warn. */
export function timesFor(r: Rules, t: Clock): { dueAt: Date | null; warnAt: Date | null } {
  if (t.neededBy) return { dueAt: opensOn(r.hours, t.neededBy), warnAt: opensBefore(r.hours, t.neededBy, WARN_DAYS) };
  const limit = r.limits[t.priority as TicketPriority];
  if (!limit) return { dueAt: null, warnAt: null };
  const after = (hours: number) =>
    countsAllHours(r, t.priority) ? new Date(+t.clockFrom + (hours * 60 + (t.pausedAll ?? 0)) * 60_000) : addWorking(r.hours, t.clockFrom, hours * 60 + (t.pausedMins ?? 0));
  return { dueAt: after(limit), warnAt: after(limit * WARN_AT) };
}

/** What to save when IT gets a ticket. */
export const startClock = (r: Rules, t: { priority: string; neededBy?: Date | null }, now = new Date()) => ({ clockFrom: now, ...timesFor(r, { ...t, clockFrom: now }) });

type Held = Omit<Clock, "clockFrom"> & { clockFrom: Date | null; pausedAt: Date | null; pausedMins: number; pausedAll: number };
/** What to save when a hold ends: the time on hold is added to the limit. Nothing if it wasn't on hold. */
export function endHold(r: Rules, t: Held, now = new Date()) {
  if (!t.pausedAt) return {};
  // If the clock was started again during the hold (a raised priority), only the time since then counts.
  const since = t.clockFrom && t.clockFrom > t.pausedAt ? t.clockFrom : t.pausedAt;
  const held = { pausedMins: t.pausedMins + workingMins(r.hours, since, now), pausedAll: t.pausedAll + Math.max(0, Math.floor((+now - +since) / 60_000)) };
  return { pausedAt: null, pauseNote: null, ...held, ...(t.clockFrom ? timesFor(r, { ...t, ...held, clockFrom: t.clockFrom }) : {}) };
}

/**
 * What to save when the priority changes. A raised priority starts its shorter limit now, or something that has
 * waited for days would be late at once. Not if it's late already: that stays late.
 */
export function newPriority(r: Rules, t: Held & { dueAt: Date | null }, priority: TicketPriority, now = new Date()) {
  if (!t.clockFrom) return { priority };
  const raised = TICKET_PRIORITIES.indexOf(priority) > TICKET_PRIORITIES.indexOf(t.priority as TicketPriority);
  const late = !t.pausedAt && !!t.dueAt && t.dueAt <= now;
  const clock = raised && !late ? { clockFrom: now, pausedMins: 0, pausedAll: 0 } : { clockFrom: t.clockFrom };
  return { priority, ...clock, ...timesFor(r, { ...t, ...clock, priority }) };
}

type Shown = { dueAt: Date | null; warnAt: Date | null; pausedAt: Date | null; neededBy: Date | null; priority: string };
/** A hold doesn't move a day it's needed by. */
export const isStopped = (t: Pick<Shown, "pausedAt" | "neededBy">) => !!t.pausedAt && !t.neededBy;

/** How an open ticket is doing. `mins` is the working time left, or how late it is. Null: no limit, or stopped. */
export function progress(r: Rules, t: Shown, now = new Date()): { state: "ok" | "soon" | "late"; mins: number; day: number } | null {
  if (!t.dueAt || isStopped(t)) return null;
  const all = countsAllHours(r, t.priority);
  const between = (a: Date, b: Date) => (all ? Math.floor((+b - +a) / 60_000) : workingMins(r.hours, a, b));
  const day = all ? 1440 : dayLength(r.hours);
  if (t.dueAt <= now) return { state: "late", mins: between(t.dueAt, now), day };
  return { state: t.warnAt && t.warnAt <= now ? "soon" : "ok", mins: between(now, t.dueAt), day };
}

/** For a finished ticket. One that turned out not to be needed is never late. */
export const wasLate = (t: { dueAt: Date | null; resolvedAt: Date | null; closedAs: string | null }) => !!t.dueAt && !!t.resolvedAt && t.resolvedAt > t.dueAt && t.closedAs !== "NOT_NEEDED";

/** After the hours, holidays or limits changed: works out every open ticket again. Finished ones stay as they were. */
export async function resetClocks(tx: OrgTx) {
  const r = await loadRules(tx);
  const open = await everyRow((p) => tx.ticket.findMany({ where: { status: { in: STILL_OPEN }, clockFrom: { not: null } }, orderBy: { id: "asc" }, ...p }));
  let moved = 0;
  for (const t of open) {
    const times = timesFor(r, { ...t, clockFrom: t.clockFrom! });
    if (+(times.dueAt ?? 0) === +(t.dueAt ?? 0) && +(times.warnAt ?? 0) === +(t.warnAt ?? 0)) continue;
    await tx.ticket.update({ where: { id: t.id }, data: times });
    moved++;
  }
  return moved;
}
