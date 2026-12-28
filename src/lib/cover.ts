// Who decides someone's requests, and who decides while that person is away.
//
//   1. Their manager. While the manager is away, the stand-in may decide too.
//   2. No manager: the company's backup approver.
//   3. No backup approver either: another IT admin.
//
// A request keeps the manager's name on it. Being a stand-in only counts on the chosen days, so nothing has
// to be moved when the days start or end. Nobody ever decides their own request (approvals.ts, tickets.ts).

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { dbFor, type OrgTx } from "@/lib/db";
import { isoDay, localTime, todayFor } from "@/lib/days";
import type { Role } from "@/lib/domain";
import { APPROVER_ROLES, canOpenPage } from "@/lib/permissions";

export { isoDay };

type StandIn = { id: string; name: string; active: boolean; role: string };
/** Their company's time zone comes along: it decides which day it is. */
type Away = { name: string; org: { setup: { timeZone: string } | null }; standIn: StandIn | null; standInFrom: Date | null; standInUntil: Date | null };
/** Add to a query so standInOf() and waitingFor() can be used on the result. */
export const withStandIn = { include: { standIn: true, org: { select: { setup: { select: { timeZone: true } } } } } } as const;

const canDecide = (p: { active: boolean; role: string }) => p.active && APPROVER_ROLES.includes(p.role as Role);

/** Who is standing in for this person today, or null. */
export function standInOf(p: Away, now = new Date()): StandIn | null {
  const { today } = localTime(p.org.setup?.timeZone ?? "UTC", now);
  if (!p.standIn || !p.standInFrom || !p.standInUntil || p.standInFrom > today || p.standInUntil < today) return null;
  return canDecide(p.standIn) ? p.standIn : null;
}

/** "Kavya Nair (standing in for Rahul Verma)", or just the name. */
export function waitingFor(p: { name: string } & Partial<Away>, now = new Date()) {
  const s = p.standIn && standInOf(p as Away, now);
  return s ? `${s.name} (standing in for ${p.name})` : p.name;
}

/** Matches requests this person may decide: their own to decide, and those of people they stand in for today. */
export function decidesFor(user: Pick<CurrentUser, "id" | "role" | "org">, now = new Date()) {
  const { today } = localTime(user.org.timeZone ?? "UTC", now);
  const own = { approverId: user.id };
  if (!APPROVER_ROLES.includes(user.role)) return own;
  return { OR: [own, { approver: { standInId: user.id, standInFrom: { lte: today }, standInUntil: { gte: today } } }] };
}

/** Who has to decide it right now: the approver, or their stand-in while they're away. Never the person who asked. */
export function decidersNow(approver: Away & StandIn, requesterId: string, now = new Date()) {
  const cover = standInOf(approver, now);
  const who = cover && cover.id !== requesterId ? cover : approver;
  return canDecide(who) && who.id !== requesterId ? [{ id: who.id, name: who.name }] : [];
}

/** The IT admins who may give the second yes for a high-risk app: not who asked, and not who gave the first one. */
export function itReviewers(c: OrgTx, requesterId: string, firstApproverId: string | null) {
  return c.employee.findMany({ where: { role: "IT_ADMIN", active: true, id: { notIn: [requesterId, firstApproverId ?? ""] } }, select: { id: true, name: true } });
}

/** Whether `actor` may decide something that waits for `approverId`. */
export async function mayDecideFor(c: OrgTx, actor: Pick<CurrentUser, "id" | "role">, approverId: string | null) {
  if (!approverId) return false;
  if (approverId === actor.id) return true;
  const approver = await c.employee.findUnique({ where: { id: approverId }, ...withStandIn });
  return !!approver && APPROVER_ROLES.includes(actor.role) && standInOf(approver)?.id === actor.id;
}

/** Why `actor` could decide it, for the audit log. */
export async function whyDecides(c: OrgTx, actor: Pick<CurrentUser, "id" | "name">, approverId: string) {
  if (approverId === actor.id) return `This request was sent to ${actor.name} to decide.`;
  const approver = await c.employee.findUnique({ where: { id: approverId }, select: { name: true } });
  return `${actor.name} is standing in for ${approver?.name ?? "the approver"}, who this request was sent to.`;
}

/** For someone without a manager: the backup approver, or else an IT admin. Never the person themselves, or `excluding`. */
export async function approverWithoutManager(c: OrgTx, requesterId: string, excluding = "") {
  const setup = await c.companySetup.findFirst({ include: { backupApprover: withStandIn } });
  const backup = setup?.backupApprover;
  if (backup && canDecide(backup) && backup.id !== requesterId && backup.id !== excluding) return backup;
  return c.employee.findFirst({
    where: { role: "IT_ADMIN", active: true, id: { notIn: [requesterId, excluding] } },
    orderBy: { createdAt: "asc" },
    ...withStandIn,
  });
}

/** Who a new request goes to. `label` is what to call them: it says so if someone is standing in. */
export async function findApprover(user: CurrentUser): Promise<{ id: string; name: string; label: string } | null> {
  const db = dbFor(user.org.id);
  const manager = user.manager && (await db.employee.findUnique({ where: { id: user.manager.id }, ...withStandIn }));
  let to = manager;
  // Their manager is away and they're the stand-in themselves: someone else has to decide.
  if (!manager || standInOf(manager)?.id === user.id) to = (await approverWithoutManager(db, user.id, manager?.id)) ?? manager;
  return to && { id: to.id, name: to.name, label: standInOf(to)?.id === user.id ? to.name : waitingFor(to) };
}

/** A high-risk app needs a second yes, from an IT admin who is neither the requester nor the first approver. */
export async function hasItReviewer(c: OrgTx, requesterId: string, approverId: string) {
  return (await c.employee.count({ where: { role: "IT_ADMIN", active: true, id: { notIn: [requesterId, approverId] } } })) > 0;
}

// ---------------------------------------------------------------- Setting a stand-in

const MAX_DAYS = 366;
const said = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Managers set their own; IT admins and company admins can set anyone's. */
const mayCover = (actor: CurrentUser, employeeId: string) =>
  actor.id === employeeId || canOpenPage(actor, "people") ? null : "You can only choose a stand-in for yourself.";

export const setStandIn = (actor: CurrentUser, input: { employeeId: string; standInId: string; from: string; until: string }): Promise<Result> =>
  change(actor, "stand_in_set", input, { notAllowed: mayCover(actor, input.employeeId) }, async (tx) => {
    const [from, until] = [new Date(`${input.from}T00:00:00Z`), new Date(`${input.until}T00:00:00Z`)];
    if (Number.isNaN(+from) || Number.isNaN(+until)) return refuse("Choose the first and the last day.");
    if (until < from) refuse("The last day can't be before the first day.");
    if (until < (await todayFor(tx))) refuse("The last day is in the past.");
    if ((+until - +from) / 864e5 > MAX_DAYS) refuse("Choose at most a year. For longer, change who the team reports to.");
    const [who, standIn] = await Promise.all([
      tx.employee.findUnique({ where: { id: input.employeeId } }),
      tx.employee.findUnique({ where: { id: input.standInId } }),
    ]);
    if (!who || !canDecide(who)) return refuse("Only managers and IT admins decide requests, so only they need a stand-in.");
    if (!standIn || !canDecide(standIn)) return refuse("The stand-in must be an active manager or IT admin.");
    if (standIn.id === who.id) refuse("Someone can't stand in for themselves.");
    await tx.employee.update({ where: { id: who.id }, data: { standInId: standIn.id, standInFrom: from, standInUntil: until } });
    const days = from.getTime() === until.getTime() ? `on ${said(from)}` : `from ${said(from)} to ${said(until)}`;
    if (standIn.id !== actor.id) await tx.notification.create({ data: { employeeId: standIn.id, text: `You're standing in for ${who.name} ${days}. Their team's requests show on your Approvals page on those days.` } });
    if (who.id !== actor.id) await tx.notification.create({ data: { employeeId: who.id, text: `${standIn.name} stands in for you ${days}. ${actor.name} set this up.` } });
    return `${standIn.name} stands in for ${who.name} ${days}.`;
  });

export const clearStandIn = (actor: CurrentUser, employeeId: string): Promise<Result> =>
  change(actor, "stand_in_clear", { employeeId }, { notAllowed: mayCover(actor, employeeId) }, async (tx) => {
    const who = await tx.employee.findUnique({ where: { id: employeeId } });
    if (!who?.standInId) return refuse("There's no stand-in to remove.");
    await tx.employee.update({ where: { id: who.id }, data: { standInId: null, standInFrom: null, standInUntil: null } });
    return `${who.name} has no stand-in any more.`;
  });
