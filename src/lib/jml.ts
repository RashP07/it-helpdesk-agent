// Joiner, Mover, Leaver (plan Stage 11). When someone joins, changes job or leaves, their access,
// requests and team follow automatically. IT admins run these from the People page; the HR system
// runs them through /api/hr-webhook (as the HR system). A start date or last day set earlier is carried
// out when it comes, by the DATES job (as the schedule). Nobody can do any of it through the chat.
//
// Each change is planned first: plan*() reads the current state and returns what would happen
// (in plain words) plus the exact operations. The People page shows the plan as a preview.
// apply*() plans again inside one transaction, on the state at that moment, and runs it:
// either everything happens or nothing does. One audit row per change.

import { randomUUID } from "node:crypto";
import { writeAudit, writeAuditAlone, type AuditEntry } from "@/lib/audit";
import { dbFor, everyRow, type OrgTx, type Prisma } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth/load-user";
import { approverWithoutManager } from "@/lib/cover";
import { addDays, isoDay, readDay, sayDay, todayAt } from "@/lib/days";
import { ROLES, type Risk, type Role } from "@/lib/domain";
import { decideAccess } from "@/lib/permissions";
import { tellApprovers } from "@/lib/tell-approver";
import { EMAIL, label } from "@/lib/text";
import { describeTicket, openInstall, openTicket } from "@/lib/tickets";

/** Who makes the change: an IT admin on the People page, the HR system through the webhook, or a date that came. */
type System<T extends "HR_SYNC" | "SCHEDULE"> = { id: T; role: T; name: string; org: CurrentUser["org"] };
export const hrSync = (org: CurrentUser["org"]): System<"HR_SYNC"> => ({ id: "HR_SYNC", role: "HR_SYNC", name: "HR system", org });
/** Only carries out what an admin or the HR system set earlier. */
export const schedule = (org: CurrentUser["org"]): System<"SCHEDULE"> => ({ id: "SCHEDULE", role: "SCHEDULE", name: "Schedule", org });
export type Actor = CurrentUser | System<"HR_SYNC"> | System<"SCHEDULE">;
const isHr = (a: Actor): a is System<"HR_SYNC"> => a.role === "HR_SYNC";
const isSystem = (a: Actor): a is System<"HR_SYNC"> | System<"SCHEDULE"> => a.role === "HR_SYNC" || a.role === "SCHEDULE";
/** The employee behind the change, if it's a person. */
const personId = (a: Actor) => (isSystem(a) ? null : a.id);

/** Works here now, or starts later. Someone who starts later has active = false and a start date. */
export const HERE_OR_COMING = { OR: [{ active: true }, { startsOn: { not: null } }] };

type History = {
  employeeId: string; event: "JOINED" | "REJOINED" | "MOVED" | "LEFT" | "CANCELLED";
  oldTitle?: string; newTitle?: string; oldRole?: string; newRole?: string;
  oldDepartmentId?: string; newDepartmentId?: string; oldManagerId?: string | null; newManagerId?: string | null;
  oldLocation?: string; newLocation?: string;
};

type Op =
  | { t: "create"; data: { id: string; name: string; email: string; title: string; role: Role; location: string; departmentId: string; managerId: string | null; active?: boolean; startsOn?: Date | null; endsOn?: Date | null } }
  | { t: "update"; id: string; data: { name?: string; email?: string; title?: string; role?: Role; departmentId?: string; managerId?: string | null; location?: string; active?: boolean; orgAdmin?: boolean; startsOn?: Date | null; endsOn?: Date | null } }
  | { t: "endSignIn"; employeeId: string }
  | { t: "endCover"; employeeId: string }
  | { t: "setManager"; id: string; managerId: string | null }
  | { t: "grant"; employeeId: string; appId: string }
  | { t: "revoke"; employeeId: string; appId: string }
  | { t: "reroute"; approvalId: string; approverId: string }
  | { t: "cancel"; approvalId: string; note: string }
  | { t: "unassign"; ticketId: string }
  | { t: "dropTicket"; ticketId: string; note: string }
  | { t: "rerouteTicket"; ticketId: string; approverId: string }
  | { t: "describeTicket"; ticketId: string; description: string; neededBy: Date | null }
  | { t: "ticket"; title: string; description: string; category: string; priority: string; requesterId: string; neededBy?: Date | null }
  | { t: "history"; data: History }
  | { t: "notify"; employeeId: string; text: string };

export type Plan = { errors: string[]; changes: string[]; ops: Op[] };
export type JmlResult = { ok: boolean; message: string; changes: string[] };

const ROLE_LABEL: Record<Role, string> = { EMPLOYEE: "Employee", MANAGER: "Manager", IT_ADMIN: "IT admin" };
const APPROVER_ROLES: Role[] = ["MANAGER", "IT_ADMIN"];

// ---------------------------------------------------------------- Inputs

export type JoinInput = { name: string; email: string; title: string; role: Role; departmentId: string; managerId: string | null; location: string; /** Someone who left, or who hasn't started yet. */ rejoinId?: string; /** Days, "2027-01-05". No start date, or one that has come: they start now. */ startsOn?: string | null; endsOn?: string | null };
export type MoveInput = { employeeId: string; title: string; role: Role; departmentId: string; managerId: string | null; location?: string; newReportIds?: string[] };
export type LeaveInput = { employeeId: string };
export type LastDayInput = { employeeId: string; endsOn: string | null };

// ---------------------------------------------------------------- Shared helpers

async function apps(c: OrgTx) {
  return c.app.findMany({ include: { departments: true }, orderBy: { name: "asc" } });
}
type AppRow = Awaited<ReturnType<typeof apps>>[number];

const policyOf = (a: AppRow) => ({ name: a.name, risk: a.risk as Risk, allStaff: a.allStaff, departmentIds: a.departments.map((d) => d.departmentId) });

/** Apps everyone in this department gets without asking: all-staff apps and the department's low-risk apps. */
function birthright(all: AppRow[], departmentId: string) {
  return all.filter((a) => decideAccess({ departmentId }, policyOf(a), false).kind === "AUTO_APPROVE");
}

/** Checks a proposed manager: active, allowed to approve, and not creating a loop (A manages B manages A). */
async function checkManager(c: OrgTx, managerId: string | null, employeeId: string | null, movingUnder: string[] = []) {
  if (!managerId) return null;
  if (managerId === employeeId) return "Someone can't be their own manager.";
  if (movingUnder.includes(managerId)) return "The new manager can't also become one of their reports.";
  const m = await c.employee.findUnique({ where: { id: managerId } });
  if (!m || !m.active) return "The chosen manager isn't an active employee.";
  if (!APPROVER_ROLES.includes(m.role as Role)) return `${m.name} isn't a manager. Change their role first.`;
  // Walk up from the new manager: if we reach the employee, it would be a loop.
  let cursor: string | null = m.managerId;
  for (let i = 0; cursor && i < 50; i++) {
    if (cursor === employeeId) return `${m.name} reports (directly or not) to this person, so they can't be their manager.`;
    cursor = (await c.employee.findUnique({ where: { id: cursor }, select: { managerId: true } }))?.managerId ?? null;
  }
  return null;
}

/**
 * After a move, walks up from the new manager using the reporting lines as they will be
 * (`after` holds the people whose manager this move changes). Reaching the person means a loop,
 * e.g. HR makes Kavya report to Lee while making Lee's own manager report to Kavya.
 */
async function loopAfterMove(c: OrgTx, employeeId: string, newManagerId: string | null, after: Map<string, string | null>) {
  let cursor = newManagerId;
  for (let i = 0; cursor && i < 100; i++) {
    if (cursor === employeeId) return true;
    cursor = after.has(cursor) ? after.get(cursor)! : ((await c.employee.findUnique({ where: { id: cursor }, select: { managerId: true } }))?.managerId ?? null);
  }
  return false;
}

async function nameOf(c: OrgTx, id: string | null) {
  if (!id) return "no manager";
  return (await c.employee.findUnique({ where: { id }, select: { name: true } }))?.name ?? "unknown";
}

/**
 * Who should decide a request now. The requester's manager (after the change), or else the backup approver or an IT admin.
 * `excluding` is someone who can no longer approve (the leaver, or a demoted manager).
 */
async function approverFor(c: OrgTx, requesterId: string, managerAfter: string | null, excluding: string) {
  if (managerAfter && managerAfter !== excluding) return managerAfter;
  return (await approverWithoutManager(c, requesterId, excluding))?.id ?? null;
}

/** Someone who can no longer decide requests can't stand in for anyone or be the backup approver. */
async function endCover(c: OrgTx, e: { id: string; name: string }): Promise<{ changes: string[]; ops: Op[] }> {
  const covered = await c.employee.findMany({ where: { standInId: e.id }, select: { name: true } });
  const backup = await c.companySetup.count({ where: { backupApproverId: e.id } });
  const changes: string[] = [];
  if (covered.length) changes.push(`They stop standing in for ${covered.map((p) => p.name).join(", ")}, who may need someone else`);
  if (backup) changes.push("They stop being the backup approver: choose someone else on the Settings page");
  return { changes, ops: [{ t: "endCover", employeeId: e.id }] };
}

async function itAdminCount(c: OrgTx, excluding: string) {
  return c.employee.count({ where: { role: "IT_ADMIN", active: true, id: { not: excluding } } });
}

/** So a stolen HR key can't be used to become an admin. */
const HR_NO_ADMINS = "The HR system can't make someone an IT admin. An IT admin or company admin does that on the People page.";

function requireAdmin(actor: Actor) {
  return isSystem(actor) || actor.role === "IT_ADMIN" || actor.orgAdmin ? null : "Only IT admins and company admins can change who works here.";
}

/** An IT admin can't demote or remove the people who run the company's account. */
function protectOrgAdmin(actor: Actor, e: { orgAdmin: boolean; name: string }) {
  return e.orgAdmin && !isSystem(actor) && !actor.orgAdmin ? `${e.name} is a company admin. Only another company admin can do this.` : null;
}

const officeName = async (c: OrgTx, id: string) => (await c.office.findFirst({ where: { id } }))?.name ?? null;

/** Collects notifications, one message per person (several lines join into one). */
class Notes {
  private by = new Map<string, string[]>();
  add(id: string | null | undefined, text: string) {
    if (!id) return;
    this.by.set(id, [...(this.by.get(id) ?? []), text]);
  }
  ops(): Op[] {
    return [...this.by].map(([employeeId, lines]) => ({ t: "notify" as const, employeeId, text: lines.join(" ") }));
  }
  get size() { return this.by.size; }
}

// ---------------------------------------------------------------- Joiner

export async function planJoin(c: OrgTx, actor: Actor, input: JoinInput): Promise<Plan> {
  const errors: string[] = [];
  const changes: string[] = [];
  const ops: Op[] = [];
  const adminError = requireAdmin(actor);
  if (adminError) return { errors: [adminError], changes, ops };

  const name = label(input.name);
  const email = input.email.trim().toLowerCase();
  const title = label(input.title);
  // Coming back: the same record is switched on again, so their history stays with them.
  const back = input.rejoinId ? await c.employee.findUnique({ where: { id: input.rejoinId }, include: { devices: true } }) : null;
  if (input.rejoinId && !back) errors.push("This person isn't in your company.");
  if (back?.active) errors.push(`${back.name} already works here.`);
  const planned = back && !back.active ? back.startsOn : null; // they were already set to start on this day
  const returning = !!back && (await c.roleHistory.count({ where: { employeeId: back.id, event: { not: "CANCELLED" } } })) > 0;
  if (name.length < 2) errors.push("Enter the person's full name.");
  const taken = await c.employee.findFirst({ where: { email } });
  if (!EMAIL.test(email)) errors.push("Enter a valid work email.");
  else if (taken?.active) errors.push("Someone already has that email.");
  else if (taken?.startsOn && taken.id !== back?.id) errors.push(`${taken.name} has that email and is set to start on ${sayDay(taken.startsOn)}. Open their page to change it.`);
  else if (taken && taken.id !== back?.id) errors.push(`${taken.name} had that email and has left. If it's the same person, open their page and choose Rejoin. If it's someone new, first change the email on the old record.`);
  if (title.length < 2) errors.push("Enter a job title.");
  if (!ROLES.includes(input.role)) errors.push("Choose a role.");
  const office = await officeName(c, input.location);
  if (!office) errors.push("Choose a location.");
  const dept = await c.department.findFirst({ where: { id: input.departmentId } });
  if (!dept) errors.push("Choose a department.");
  if (input.role === "IT_ADMIN" && input.departmentId !== "IT") errors.push("Only people in IT can be IT admins.");
  // Unless an admin already chose that for someone who hasn't started: then HR may still change the rest.
  if (input.role === "IT_ADMIN" && isHr(actor) && !(planned && back?.role === "IT_ADMIN")) errors.push(HR_NO_ADMINS);
  const managerError = await checkManager(c, input.managerId, null);
  if (managerError) errors.push(managerError);
  const today = await todayAt(c, input.location);
  const wanted = input.startsOn ? readDay(input.startsOn) : null;
  if (input.startsOn && !wanted) errors.push("The first day isn't a real date.");
  const startsOn = wanted && wanted > today ? wanted : null; // null: they start now
  if (startsOn && startsOn > addDays(today, MAX_AHEAD)) errors.push("The first day is more than a year away. Check the date.");
  const endsOn = input.endsOn ? readDay(input.endsOn) : null;
  const endError = input.endsOn ? lastDayError(endsOn, startsOn ?? today) : null;
  if (endError) errors.push(endError);
  if (errors.length) return { errors, changes, ops };
  if (startsOn) return planLater(c, actor, { ...input, name, email, title }, { startsOn, endsOn, planned, back, returning, office: office!, department: dept!.name });

  const id = back?.id ?? randomUUID();
  const data = { name, email, title, role: input.role, location: input.location, departmentId: input.departmentId, managerId: input.managerId, endsOn };
  ops.push(back ? { t: "update", id, data: { ...data, active: true, startsOn: null } } : { t: "create", data: { id, ...data } });
  if (returning) changes.push("Bring them back with their old history. They sign in with the email above");
  changes.push(`${returning ? "Rejoin" : planned ? "Start" : "Create"} ${name} (${title}, ${dept!.name}, ${ROLE_LABEL[input.role]}), reporting to ${await nameOf(c, input.managerId)}`);

  if (endsOn) changes.push(`Stop their access after their last day, ${sayDay(endsOn)}`);

  const starter = birthright(await apps(c), input.departmentId);
  for (const a of starter) ops.push({ t: "grant", employeeId: id, appId: a.id });
  const starterNames = starter.map((a) => a.name).join(", ");
  if (starterNames) changes.push(`Give starter apps: ${starterNames}`);
  // If they were planned, IT got that ticket weeks ago.
  if (!planned) {
    ops.push({ ...laptopTicket({ name, email, title, returning, office: office!, department: dept!.name, devices: back?.devices ?? [] }), requesterId: personId(actor) ?? id });
    changes.push("Open a ticket for IT to prepare a laptop");
  } else if (planned > today) {
    // They start earlier than IT was told.
    const open = await openLaptopTicket(c, back!.email);
    const ticket = laptopTicket({ name, email, title, returning, office: office!, department: dept!.name, startsOn: today, devices: back!.devices });
    if (open) {
      ops.push({ t: "describeTicket", ticketId: open.id, description: ticket.description, neededBy: today });
      changes.push(`Update IT's laptop ticket #${open.number}: it's needed now`);
    }
  }
  if (input.role !== "EMPLOYEE") changes.push(`They can open the Approvals page as ${ROLE_LABEL[input.role]}`);
  ops.push({ t: "history", data: { employeeId: id, event: returning ? "REJOINED" : "JOINED", newTitle: title, newRole: input.role, newDepartmentId: input.departmentId, newManagerId: input.managerId, newLocation: input.location } });
  const notes = new Notes();
  notes.add(id, `Welcome ${returning ? "back " : ""}to ${actor.org.name}! You start as ${title} in ${dept!.name}.${starterNames ? ` Your starter apps are ready: ${starterNames}.` : ""}`);
  notes.add(input.managerId, planned ? `${name} starts today in your team as ${title}.` : `${name} joins your team as ${title}. IT is preparing their laptop.`);
  ops.push(...notes.ops());
  changes.push(`Notify ${notes.size === 1 ? name : `${name} and their manager`}`);
  return { errors, changes, ops };
}

const MAX_AHEAD = 366; // days

function lastDayError(day: Date | null, from: Date) {
  if (!day) return "The last day isn't a real date.";
  if (day < from) return "The last day can't be before the first day, or in the past.";
  return day > addDays(from, 3660) ? "The last day is more than ten years away. Check the date." : null;
}

type Laptop = { name: string; email: string; title: string; returning: boolean; office: string; department: string; startsOn?: Date; devices: { model: string; serial: string }[] };
const LAPTOP_TITLE = "prepare a laptop for ";
function laptopTicket(p: Laptop) {
  return {
    t: "ticket" as const, category: "HARDWARE", priority: "HIGH", neededBy: p.startsOn ?? null,
    title: `${p.returning ? "Rejoiner" : "New joiner"}: ${LAPTOP_TITLE}${p.name}`,
    description: `${p.name} joins ${p.department} as ${p.title} (${p.office})${p.startsOn ? ` on ${sayDay(p.startsOn)}` : ""}. Work email: ${p.email}. Prepare and ship a laptop and set up their accounts.${p.devices.length ? ` Still recorded with them from before: ${p.devices.map((d) => `${d.model} (${d.serial})`).join(", ")}.` : ""}`,
  };
}
/** The laptop ticket IT still has open for someone who hasn't started. */
const openLaptopTicket = (c: OrgTx, email: string) =>
  c.ticket.findFirst({ where: { status: { in: ["OPEN", "IN_PROGRESS"] }, category: "HARDWARE", title: { contains: LAPTOP_TITLE }, description: { contains: `Work email: ${email}. ` } }, orderBy: { number: "desc" } });

type Later = { startsOn: Date; endsOn: Date | null; planned: Date | null; back: Prisma.EmployeeGetPayload<{ include: { devices: true } }> | null; returning: boolean; office: string; department: string };

/** Starts on a later day. Until then they can't sign in and have no access; only the laptop gets prepared. */
async function planLater(c: OrgTx, actor: Actor, input: JoinInput, p: Later): Promise<Plan> {
  const [changes, ops]: [string[], Op[]] = [[], []];
  const { name, email, title } = input;
  const id = p.back?.id ?? randomUUID();
  const day = sayDay(p.startsOn);
  const data = { name, email, title, role: input.role, location: input.location, departmentId: input.departmentId, managerId: input.managerId, active: false, startsOn: p.startsOn, endsOn: p.endsOn };
  ops.push(p.back ? { t: "update", id, data } : { t: "create", data: { id, ...data } });
  changes.push(`${name} starts on ${day} as ${title} (${p.department}, ${ROLE_LABEL[input.role]}), reporting to ${await nameOf(c, input.managerId)}`);
  if (p.planned && +p.planned !== +p.startsOn) changes.push(`This replaces the earlier start date, ${sayDay(p.planned)}`);
  changes.push("Until then they can't sign in and have no access. On that day they get their starter apps automatically");
  if (p.endsOn) changes.push(`Stop their access after their last day, ${sayDay(p.endsOn)}`);

  const ticket = laptopTicket({ name, email, title, returning: p.returning, office: p.office, department: p.department, startsOn: p.startsOn, devices: p.back?.devices ?? [] });
  if (!p.planned) {
    ops.push({ ...ticket, requesterId: personId(actor) ?? id });
    changes.push("Open a ticket for IT to prepare a laptop before that day");
  } else {
    const open = await openLaptopTicket(c, p.back!.email);
    if (open && open.description !== ticket.description) {
      ops.push({ t: "describeTicket", ticketId: open.id, description: ticket.description, neededBy: ticket.neededBy });
      changes.push(`Update IT's laptop ticket #${open.number}`);
    }
  }
  const notes = new Notes();
  if (input.managerId && (!p.planned || +p.planned !== +p.startsOn || p.back?.managerId !== input.managerId)) {
    notes.add(input.managerId, `${name} joins your team as ${title} on ${day}.`);
    changes.push("Notify their manager");
  }
  ops.push(...notes.ops());
  return { errors: [], changes, ops };
}

/** Their first day has come. Planned from what's on their record now, so a change made since then counts. */
export async function planStart(c: OrgTx, actor: Actor, id: string): Promise<Plan> {
  const e = await c.employee.findUnique({ where: { id } });
  if (!e || e.active || !e.startsOn || e.startsOn > (await todayAt(c, e.location))) return { errors: ["The start date was changed."], changes: [], ops: [] };
  const noManager = await checkManager(c, e.managerId, null); // they may have left, or stopped being a manager
  const plan = await planJoin(c, actor, {
    name: e.name, email: e.email, title: e.title, role: e.role as Role, departmentId: e.departmentId, managerId: noManager ? null : e.managerId, location: e.location,
    rejoinId: e.id, endsOn: e.endsOn && isoDay(e.endsOn),
  });
  if (noManager) plan.changes.push("Their manager can't be used any more, so they start without one");
  return plan;
}

// ---------------------------------------------------------------- A new department or manager

export const withAccess = {
  grants: { include: { app: { include: { departments: true } } } },
  approvalsRequested: { where: { status: "PENDING" }, include: { app: { include: { departments: true } } } },
} as const;
type WithAccess = Pick<Prisma.EmployeeGetPayload<{ include: typeof withAccess }>, "id" | "grants" | "approvalsRequested">;

/** What working in another department means for someone's apps and waiting requests. */
export async function accessInDepartment(c: OrgTx, e: WithAccess, dept: { id: string; name: string }) {
  const [changes, ops, told, cancelled]: [string[], Op[], string[], Set<string>] = [[], [], [], new Set()];
  const notAllowed = (a: AppRow) => decideAccess({ departmentId: dept.id }, policyOf(a), false).kind === "NOT_ELIGIBLE";
  const keep: string[] = [];
  for (const g of e.grants) {
    if (!notAllowed(g.app)) { keep.push(g.appId); continue; }
    ops.push({ t: "revoke", employeeId: e.id, appId: g.appId });
    changes.push(`Remove ${g.app.name} (not used by ${dept.name})`);
    told.push(`Your ${g.app.name} access was removed (${dept.name} doesn't use it).`);
    const install = await openInstall(c, e.id, g.appId);
    if (install) {
      ops.push({ t: "dropTicket", ticketId: install.id, note: `Not needed: moved to ${dept.name}` });
      changes.push(`Close ticket #${install.number}: ${g.app.name} no longer needs installing`);
    }
  }
  const add = birthright(await apps(c), dept.id).filter((a) => !keep.includes(a.id));
  for (const a of add) ops.push({ t: "grant", employeeId: e.id, appId: a.id });
  if (add.length) changes.push(`Give ${dept.name} starter apps: ${add.map((a) => a.name).join(", ")}`);
  for (const r of e.approvalsRequested.filter((r) => notAllowed(r.app))) {
    cancelled.add(r.id);
    ops.push({ t: "cancel", approvalId: r.id, note: `Cancelled: moved to ${dept.name}` });
    changes.push(`Cancel their ${r.app.name} request (not allowed in ${dept.name})`);
    told.push(`Your ${r.app.name} request was cancelled because ${dept.name} can't use it.`);
  }
  return { changes, ops, told, cancelled };
}

/** After these people got a new manager: requests still waiting for the old one go to the new one. */
export async function followManager(c: OrgTx, requesterIds: string[]): Promise<Op[]> {
  const ops: Op[] = [];
  const notes = new Notes();
  const theirs = new Set(requesterIds);
  const waiting = (await everyRow((p) => c.approval.findMany({ where: { status: "PENDING", managerApprovedAt: null }, include: { app: true, requester: true }, orderBy: { id: "asc" }, ...p }))).filter((a) => theirs.has(a.requesterId));
  const tickets = (await everyRow((p) => c.ticket.findMany({ where: { status: "AWAITING_APPROVAL" }, include: { requester: true }, orderBy: { id: "asc" }, ...p }))).filter((t) => theirs.has(t.requesterId));
  const move = async (r: { approverId: string | null; requesterId: string; requester: { name: string; managerId: string | null } }, what: string, op: (to: string) => Op) => {
    const to = await approverFor(c, r.requesterId, r.requester.managerId, "");
    if (!to || to === r.approverId) return;
    ops.push(op(to));
    notes.add(r.requesterId, `Your ${what} now goes to ${await nameOf(c, to)}.`);
    notes.add(to, `${r.requester.name}'s ${what} is now waiting for you.`);
  };
  for (const a of waiting) await move(a, `${a.app.name} request`, (to) => ({ t: "reroute", approvalId: a.id, approverId: to }));
  for (const t of tickets) await move(t, `ticket #${t.number}`, (to) => ({ t: "rerouteTicket", ticketId: t.id, approverId: to }));
  return [...ops, ...notes.ops()];
}

// ---------------------------------------------------------------- Mover

export async function planMove(c: OrgTx, actor: Actor, input: MoveInput): Promise<Plan> {
  const errors: string[] = [];
  const changes: string[] = [];
  const ops: Op[] = [];
  const adminError = requireAdmin(actor);
  if (adminError) return { errors: [adminError], changes, ops };

  const e = await c.employee.findUnique({
    where: { id: input.employeeId },
    include: { department: true, reports: { where: HERE_OR_COMING }, ...withAccess },
  });
  if (e?.startsOn) return { errors: [`${e.name} hasn't started yet. Change their details on their page.`], changes, ops };
  if (!e || !e.active) return { errors: ["This person isn't an active employee."], changes, ops };
  if (e.id === actor.id) return { errors: ["You can't change your own job. Ask another IT admin."], changes, ops };
  const protectedError = protectOrgAdmin(actor, e);
  if (protectedError) return { errors: [protectedError], changes, ops };

  const title = label(input.title);
  const newReportIds = [...new Set(input.newReportIds ?? [])];
  if (title.length < 2) errors.push("Enter a job title.");
  if (!ROLES.includes(input.role)) errors.push("Choose a role.");
  const dept = await c.department.findFirst({ where: { id: input.departmentId } });
  if (!dept) errors.push("Choose a department.");
  if (input.role === "IT_ADMIN" && input.departmentId !== "IT") errors.push("Only people in IT can be IT admins.");
  if (input.role === "IT_ADMIN" && e.role !== "IT_ADMIN" && isHr(actor)) errors.push(HR_NO_ADMINS);
  const location = input.location ?? e.location;
  const office = await officeName(c, location);
  if (!office && location !== e.location) errors.push("Choose a location.");
  if (e.role === "IT_ADMIN" && input.role !== "IT_ADMIN" && (await itAdminCount(c, e.id)) === 0) errors.push("This is the last IT admin; make someone else an IT admin first.");
  const managerError = await checkManager(c, input.managerId, e.id, newReportIds);
  if (managerError) errors.push(managerError);
  if (newReportIds.length && !APPROVER_ROLES.includes(input.role)) errors.push("Only managers can have people report to them. Set the role to Manager.");
  const newReports = newReportIds.length ? await c.employee.findMany({ where: { id: { in: newReportIds }, active: true } }) : [];
  if (newReports.length !== newReportIds.length) errors.push("Some of the chosen reports aren't active employees.");
  if (newReportIds.includes(e.id)) errors.push("Someone can't report to themselves.");
  if (errors.length) return { errors, changes, ops };

  const deptChanged = input.departmentId !== e.departmentId;
  const managerChanged = input.managerId !== e.managerId;
  const losesApprover = APPROVER_ROLES.includes(e.role as Role) && !APPROVER_ROLES.includes(input.role);
  const gainsApprover = APPROVER_ROLES.includes(input.role) && !APPROVER_ROLES.includes(e.role as Role);
  const notes = new Notes();
  const told: string[] = []; // what the person themselves is told

  // 1. The person's own record.
  const data: Extract<Op, { t: "update" }>["data"] = {};
  if (title !== e.title) { data.title = title; changes.push(`Title: ${e.title} → ${title}`); }
  if (input.role !== e.role) {
    data.role = input.role;
    changes.push(`Role: ${ROLE_LABEL[e.role as Role]} → ${ROLE_LABEL[input.role]}${gainsApprover ? " (gets the Approvals page)" : losesApprover ? " (loses the Approvals page)" : ""}`);
    told.push(`Your role is now ${ROLE_LABEL[input.role]}${gainsApprover ? ": you can approve your team's access requests on the Approvals page" : ""}.`);
  }
  if (deptChanged) { data.departmentId = input.departmentId; changes.push(`Department: ${e.department.name} → ${dept!.name}`); told.push(`You've moved to ${dept!.name}.`); }
  if (managerChanged) {
    data.managerId = input.managerId;
    changes.push(`Manager: ${await nameOf(c, e.managerId)} → ${await nameOf(c, input.managerId)}`);
    if (input.managerId) told.push(`Your manager is now ${await nameOf(c, input.managerId)}.`);
    notes.add(input.managerId, `${e.name} now reports to you.`);
  }
  if (location !== e.location) { data.location = location; changes.push(`Location: ${(await officeName(c, e.location)) ?? e.location} → ${office}`); told.push(`Your location is now ${office}.`); }
  if (title !== e.title && !told.length) told.push(`Your title is now ${title}.`);
  if (Object.keys(data).length) {
    ops.push({ t: "update", id: e.id, data });
    ops.push({
      t: "history",
      data: {
        employeeId: e.id, event: "MOVED",
        oldTitle: e.title, newTitle: title, oldRole: e.role, newRole: input.role,
        oldDepartmentId: e.departmentId, newDepartmentId: input.departmentId,
        oldManagerId: e.managerId, newManagerId: input.managerId, oldLocation: e.location, newLocation: location,
      },
    });
  }

  if (losesApprover) {
    const cover = await endCover(c, e);
    changes.push(...cover.changes);
    ops.push(...cover.ops);
  }

  // 2. Access: a new department means apps the new team can't have go, and its starter apps come.
  const access = deptChanged ? await accessInDepartment(c, e, dept!) : null;
  if (access) { changes.push(...access.changes); ops.push(...access.ops); told.push(...access.told); }

  // 3. Their other waiting requests go to the new manager.
  for (const r of e.approvalsRequested) {
    if (managerChanged && !r.managerApprovedAt && !access?.cancelled.has(r.id)) {
      const to = await approverFor(c, e.id, input.managerId, e.id);
      if (to && to !== r.approverId) {
        ops.push({ t: "reroute", approvalId: r.id, approverId: to });
        changes.push(`Send their ${r.app.name} request to ${await nameOf(c, to)}`);
        told.push(`Your ${r.app.name} request now goes to ${await nameOf(c, to)}.`);
        notes.add(to, `${e.name}'s ${r.app.name} request is now waiting for you.`);
      }
    }
  }

  // 4. Their team: a manager who moves department or stops being a manager hands their reports up.
  const handOver = deptChanged || losesApprover ? e.reports.filter((r) => !newReportIds.includes(r.id)) : [];
  const managerAfter = new Map<string, string | null>();
  for (const r of handOver) {
    const to = e.managerId; // the person above them, before this change
    ops.push({ t: "setManager", id: r.id, managerId: to });
    managerAfter.set(r.id, to);
    notes.add(r.id, `Your manager is now ${await nameOf(c, to)}.`);
  }
  if (handOver.length) changes.push(`Move ${handOver.length} report(s) to ${await nameOf(c, e.managerId)}: ${handOver.map((r) => r.name).join(", ")}`);

  for (const r of newReports) {
    ops.push({ t: "setManager", id: r.id, managerId: e.id });
    managerAfter.set(r.id, e.id);
    notes.add(r.id, `${e.name} is now your manager and approves your access requests.`);
  }
  if (newReports.length) told.push(`${newReports.map((r) => r.name).join(", ")} now ${newReports.length === 1 ? "reports" : "report"} to you.`);
  if (newReports.length) changes.push(`${newReports.map((r) => r.name).join(", ")} now ${newReports.length === 1 ? "reports" : "report"} to ${e.name}`);
  if (await loopAfterMove(c, e.id, input.managerId, managerAfter)) {
    return { errors: [`This would make a reporting loop: ${await nameOf(c, input.managerId)} would end up reporting (directly or not) to ${e.name}. Choose a different manager or different reports.`], changes: [], ops: [] };
  }

  // 5. Requests waiting for a manager's decision follow the reporting line.
  const affected = [...managerAfter.keys()];
  const waiting = await everyRow((p) => c.approval.findMany({
    where: {
      status: "PENDING",
      managerApprovedAt: null,
      OR: [{ requesterId: { in: affected } }, ...(losesApprover ? [{ approverId: e.id }] : [])],
    },
    include: { app: true, requester: true },
    orderBy: { id: "asc" },
    ...p,
  }));
  for (const a of waiting) {
    const mgr = managerAfter.has(a.requesterId) ? managerAfter.get(a.requesterId)! : a.requester.managerId;
    const to = await approverFor(c, a.requesterId, mgr, losesApprover ? e.id : "");
    if (to && to !== a.approverId) {
      ops.push({ t: "reroute", approvalId: a.id, approverId: to });
      changes.push(`Send ${a.requester.name}'s ${a.app.name} request to ${await nameOf(c, to)}`);
      notes.add(a.requesterId, `Your ${a.app.name} request now goes to ${await nameOf(c, to)}.`);
      notes.add(a.approverId, `${a.requester.name}'s ${a.app.name} request moved to ${await nameOf(c, to)}.`);
      if (to === e.id) told.push(`${a.requester.name}'s ${a.app.name} request is waiting for you.`);
      else notes.add(to, `${a.requester.name}'s ${a.app.name} request is now waiting for you.`);
    }
  }

  // Tickets waiting for a manager's yes do too, including this person's own if their manager changed.
  const waitingTickets = await everyRow((p) => c.ticket.findMany({
    where: {
      status: "AWAITING_APPROVAL",
      OR: [{ requesterId: { in: [...affected, ...(managerChanged ? [e.id] : [])] } }, ...(losesApprover ? [{ approverId: e.id }] : [])],
    },
    include: { requester: true },
    orderBy: { id: "asc" },
    ...p,
  }));
  for (const t of waitingTickets) {
    const mgr = t.requesterId === e.id ? input.managerId : managerAfter.has(t.requesterId) ? managerAfter.get(t.requesterId)! : t.requester.managerId;
    const to = await approverFor(c, t.requesterId, mgr, losesApprover ? e.id : "");
    if (!to || to === t.approverId) continue;
    ops.push({ t: "rerouteTicket", ticketId: t.id, approverId: to });
    changes.push(`Send ${t.requester.name}'s ticket #${t.number} to ${await nameOf(c, to)} for approval`);
    if (t.requesterId === e.id) told.push(`Your ticket #${t.number} now waits for ${await nameOf(c, to)}.`);
    else notes.add(t.requesterId, `Your ticket #${t.number} now waits for ${await nameOf(c, to)}.`);
    if (to === e.id) told.push(`${t.requester.name}'s ticket #${t.number} is waiting for you.`);
    else notes.add(to, `${t.requester.name}'s ticket #${t.number} is now waiting for you.`);
  }

  if (ops.length === 0) changes.push("Nothing changes.");
  else {
    notes.add(e.id, told.join(" ") || "Your job details were updated.");
    ops.push(...notes.ops());
    changes.push(`Notify ${notes.size} ${notes.size === 1 ? "person" : "people"} of what changed for them`);
  }
  return { errors, changes, ops };
}

// ---------------------------------------------------------------- Leaver

export async function planLeave(c: OrgTx, actor: Actor, input: LeaveInput): Promise<Plan> {
  const changes: string[] = [];
  const ops: Op[] = [];
  const adminError = requireAdmin(actor);
  if (adminError) return { errors: [adminError], changes, ops };

  const e = await c.employee.findUnique({
    where: { id: input.employeeId },
    include: {
      grants: { include: { app: true } },
      reports: { where: HERE_OR_COMING },
      devices: true,
      approvalsRequested: { where: { status: "PENDING" }, include: { app: true } },
      ticketsAssigned: { where: { status: { in: ["OPEN", "IN_PROGRESS"] } }, orderBy: { number: "asc" } },
    },
  });
  if (e?.startsOn && !e.active) return planCancelStart(c, actor, e, e.startsOn);
  if (!e || !e.active) return { errors: ["This person has already left."], changes, ops };
  if (e.id === actor.id) return { errors: ["You can't offboard yourself. Ask another IT admin."], changes, ops };
  const protectedError = protectOrgAdmin(actor, e);
  if (protectedError) return { errors: [protectedError], changes, ops };
  if (e.orgAdmin && (await c.employee.count({ where: { orgAdmin: true, active: true, id: { not: e.id } } })) === 0) {
    return { errors: ["This is the last company admin; make someone else one on the Settings page first."], changes, ops };
  }
  if (e.role === "IT_ADMIN" && (await itAdminCount(c, e.id)) === 0) return { errors: ["This is the last IT admin; make someone else an IT admin first."], changes, ops };

  ops.push({ t: "update", id: e.id, data: { active: false, orgAdmin: false, endsOn: null } });
  ops.push({ t: "endSignIn", employeeId: e.id });
  ops.push({ t: "history", data: { employeeId: e.id, event: "LEFT", oldTitle: e.title, oldRole: e.role, oldDepartmentId: e.departmentId, oldManagerId: e.managerId, oldLocation: e.location } });
  changes.push(`Sign ${e.name} out everywhere and block sign-in`);
  const cover = await endCover(c, e);
  changes.push(...cover.changes);
  ops.push(...cover.ops);
  const notes = new Notes();
  const dropped = new Set<string>();
  for (const g of e.grants) {
    ops.push({ t: "revoke", employeeId: e.id, appId: g.appId });
    const install = await openInstall(c, e.id, g.appId);
    if (!install) continue;
    dropped.add(install.id);
    ops.push({ t: "dropTicket", ticketId: install.id, note: "Not needed: left the company" });
    changes.push(`Close ticket #${install.number}: ${g.app.name} no longer needs installing`);
  }
  if (e.grants.length) changes.push(`Remove all access: ${e.grants.map((g) => g.app.name).join(", ")}`);
  for (const r of e.approvalsRequested) ops.push({ t: "cancel", approvalId: r.id, note: "Cancelled: left the company" });
  if (e.approvalsRequested.length) changes.push(`Cancel their waiting requests: ${e.approvalsRequested.map((r) => r.app.name).join(", ")}`);

  const managerAfter = new Map<string, string | null>();
  for (const r of e.reports) {
    ops.push({ t: "setManager", id: r.id, managerId: e.managerId });
    managerAfter.set(r.id, e.managerId);
    notes.add(r.id, `${e.name} has left. Your manager is now ${await nameOf(c, e.managerId)}.`);
  }
  if (e.reports.length) changes.push(`Move ${e.reports.length} report(s) to ${await nameOf(c, e.managerId)}`);

  const waiting = await everyRow((p) => c.approval.findMany({
    where: { status: "PENDING", managerApprovedAt: null, approverId: e.id },
    include: { app: true, requester: true },
    orderBy: { id: "asc" },
    ...p,
  }));
  for (const a of waiting) {
    const mgr = managerAfter.has(a.requesterId) ? managerAfter.get(a.requesterId)! : a.requester.managerId;
    const to = await approverFor(c, a.requesterId, mgr, e.id);
    if (to) {
      ops.push({ t: "reroute", approvalId: a.id, approverId: to });
      changes.push(`Send ${a.requester.name}'s ${a.app.name} request to ${await nameOf(c, to)}`);
      notes.add(a.requesterId, `Your ${a.app.name} request now goes to ${await nameOf(c, to)}.`);
      notes.add(to, `${a.requester.name}'s ${a.app.name} request is now waiting for you.`);
    }
  }
  // The same for tickets waiting for them. Their own requests for new things are no longer needed.
  const waitingTickets = await everyRow((p) => c.ticket.findMany({ where: { status: "AWAITING_APPROVAL", approverId: e.id }, include: { requester: true }, orderBy: { id: "asc" }, ...p }));
  for (const t of waitingTickets) {
    const mgr = managerAfter.has(t.requesterId) ? managerAfter.get(t.requesterId)! : t.requester.managerId;
    const to = await approverFor(c, t.requesterId, mgr, e.id);
    if (!to) continue;
    ops.push({ t: "rerouteTicket", ticketId: t.id, approverId: to });
    changes.push(`Send ${t.requester.name}'s ticket #${t.number} to ${await nameOf(c, to)} for approval`);
    notes.add(t.requesterId, `Your ticket #${t.number} now waits for ${await nameOf(c, to)}.`);
    notes.add(to, `${t.requester.name}'s ticket #${t.number} is now waiting for you.`);
  }
  const ownRequests = await c.ticket.findMany({
    where: { requesterId: e.id, approverId: { not: null }, status: { in: ["AWAITING_APPROVAL", "OPEN", "IN_PROGRESS"] } },
  });
  for (const t of ownRequests) {
    dropped.add(t.id);
    ops.push({ t: "dropTicket", ticketId: t.id, note: "Not needed: left the company" });
  }
  if (ownRequests.length) changes.push(`Close their ticket requests: ${ownRequests.map((t) => `#${t.number}`).join(", ")}`);
  notes.add(e.managerId, `${e.name} has left the company. Their access has been removed.`);

  // Tickets they were working on go back to the IT queue, so they don't wait on someone who has left.
  const toHandBack = e.ticketsAssigned.filter((t) => !dropped.has(t.id));
  for (const t of toHandBack) {
    ops.push({ t: "unassign", ticketId: t.id });
    if (t.requesterId !== e.id) notes.add(t.requesterId, `Ticket #${t.number} will be picked up by someone else in IT (${e.name} has left).`);
  }
  if (toHandBack.length) {
    changes.push(`Return ${toHandBack.length} open ticket(s) assigned to them to the IT queue: ${toHandBack.map((t) => `#${t.number}`).join(", ")}`);
  }

  if (e.devices.length) {
    const list = e.devices.map((d) => `${d.model} (${d.serial})`).join(", ");
    ops.push({
      t: "ticket", category: "HARDWARE", priority: "MEDIUM",
      title: `Leaver: collect devices from ${e.name}`,
      description: `${e.name} has left. Collect and wipe: ${list}.`,
      requesterId: personId(actor) ?? e.id,
    });
    changes.push(`Open a ticket to collect and wipe ${e.devices.length} device(s)`);
  }
  ops.push(...notes.ops());
  if (notes.size) changes.push(`Notify ${notes.size} ${notes.size === 1 ? "person" : "people"} of what changed for them`);
  return { errors: [], changes, ops };
}

/** They aren't coming after all. Nothing was given to them yet, so there's little to undo. */
async function planCancelStart(c: OrgTx, actor: Actor, e: Prisma.EmployeeGetPayload<{ include: { devices: true } }>, startsOn: Date): Promise<Plan> {
  const ops: Op[] = [
    { t: "update", id: e.id, data: { startsOn: null, endsOn: null } },
    { t: "history", data: { employeeId: e.id, event: "CANCELLED", oldTitle: e.title, oldRole: e.role, oldDepartmentId: e.departmentId, oldManagerId: e.managerId, oldLocation: e.location } },
  ];
  const changes = [`${e.name} doesn't start on ${sayDay(startsOn)}`];
  const ticket = await openLaptopTicket(c, e.email);
  if (ticket) {
    ops.push({ t: "dropTicket", ticketId: ticket.id, note: "Not needed: they aren't joining" });
    changes.push(`Close IT's laptop ticket #${ticket.number}`);
  }
  if (e.devices.length) {
    ops.push({
      t: "ticket", category: "HARDWARE", priority: "MEDIUM", title: `Not joining: get back what was prepared for ${e.name}`,
      description: `${e.name} isn't joining. Already recorded with them: ${e.devices.map((d) => `${d.model} (${d.serial})`).join(", ")}.`, requesterId: personId(actor) ?? e.id,
    });
    changes.push(`Open a ticket to get back ${e.devices.length} device(s)`);
  }
  if (e.managerId) {
    ops.push({ t: "notify", employeeId: e.managerId, text: `${e.name} isn't joining your team after all.` });
    changes.push("Notify their manager");
  }
  return { errors: [], changes, ops };
}

/** Their last day has come and gone. */
export async function planEnd(c: OrgTx, actor: Actor, id: string): Promise<Plan> {
  const e = await c.employee.findUnique({ where: { id } });
  if (!e?.active || !e.endsOn || e.endsOn >= (await todayAt(c, e.location))) return { errors: ["The last day was changed."], changes: [], ops: [] };
  return planLeave(c, actor, { employeeId: id });
}

/**
 * Sets, changes or removes someone's last day. The person isn't told: a last day can be news they should
 * hear from someone, not from an app. Only admins see it.
 */
export async function planLastDay(c: OrgTx, actor: Actor, input: LastDayInput): Promise<Plan> {
  const no = (error: string): Plan => ({ errors: [error], changes: [], ops: [] });
  const adminError = requireAdmin(actor);
  if (adminError) return no(adminError);
  const e = await c.employee.findUnique({ where: { id: input.employeeId } });
  if (!e || (!e.active && !e.startsOn)) return no("This person has already left.");
  if (e.id === actor.id) return no("You can't set your own last day. Ask another IT admin.");
  const protectedError = protectOrgAdmin(actor, e);
  if (protectedError) return no(protectedError);
  const update = (endsOn: Date | null): Op[] => [{ t: "update", id: e.id, data: { endsOn } }];
  if (!input.endsOn) return e.endsOn ? { errors: [], changes: [`${e.name} has no last day any more. They stay until someone offboards them`], ops: update(null) } : no("There's no last day to remove.");

  const day = readDay(input.endsOn);
  const error = lastDayError(day, e.startsOn ?? (await todayAt(c, e.location)));
  if (error || !day) return no(error ?? "The last day isn't a real date.");
  if (e.orgAdmin && (await c.employee.count({ where: { orgAdmin: true, active: true, id: { not: e.id } } })) === 0) return no("This is the last company admin; make someone else one on the Settings page first.");
  if (e.active && e.role === "IT_ADMIN" && (await itAdminCount(c, e.id)) === 0) return no("This is the last IT admin; make someone else an IT admin first.");
  return { errors: [], changes: [`${e.name}'s last day is ${sayDay(day)}. After that day they're offboarded automatically: signed out, access removed, team and requests handed over`], ops: update(day) };
}

// ---------------------------------------------------------------- Apply

export async function run(tx: OrgTx, actor: Actor, ops: Op[]) {
  const moved: Parameters<typeof tellApprovers>[1] = [];
  for (const op of ops) {
    switch (op.t) {
      case "create":
        await tx.employee.create({ data: op.data });
        break;
      case "update":
        await tx.employee.update({ where: { id: op.id }, data: op.data });
        if (op.data.managerId || op.data.active === false) await tx.fixItem.deleteMany({ where: { employeeId: op.id, kind: "MANAGER" } });
        break;
      case "endSignIn":
        await tx.account.deleteMany({ where: { employeeId: op.employeeId } });
        await tx.invite.deleteMany({ where: { employeeId: op.employeeId } });
        break;
      case "endCover": {
        const none = { standInId: null, standInFrom: null, standInUntil: null };
        await tx.employee.updateMany({ where: { standInId: op.employeeId }, data: none });
        await tx.employee.update({ where: { id: op.employeeId }, data: none });
        await tx.companySetup.updateMany({ where: { backupApproverId: op.employeeId }, data: { backupApproverId: null } });
        break;
      }
      case "setManager":
        await tx.employee.update({ where: { id: op.id }, data: { managerId: op.managerId } });
        break;
      case "grant":
        await tx.grant.upsert({
          where: { employeeId_appId: { employeeId: op.employeeId, appId: op.appId } },
          create: { employeeId: op.employeeId, appId: op.appId, source: "BIRTHRIGHT" },
          update: {},
        });
        break;
      case "revoke":
        await tx.grant.deleteMany({ where: { employeeId: op.employeeId, appId: op.appId } });
        break;
      case "reroute":
        moved.push({ approvalId: op.approvalId });
        await tx.approval.update({ where: { id: op.approvalId }, data: { approverId: op.approverId } });
        break;
      case "cancel":
        await tx.approval.update({
          where: { id: op.approvalId },
          data: { status: "DENIED", decisionNote: op.note, decidedById: personId(actor), decidedAt: new Date() },
        });
        break;
      case "unassign":
        await tx.ticket.update({ where: { id: op.ticketId }, data: { assigneeId: null, status: "OPEN" } });
        break;
      case "dropTicket":
        await tx.ticket.update({ where: { id: op.ticketId }, data: { status: "CLOSED", resolvedAt: new Date(), closedAs: "NOT_NEEDED", closeNote: op.note } });
        break;
      case "rerouteTicket":
        moved.push({ ticketId: op.ticketId });
        await tx.ticket.update({ where: { id: op.ticketId }, data: { approverId: op.approverId } });
        break;
      case "describeTicket":
        await describeTicket(tx, op.ticketId, op.description, op.neededBy);
        break;
      case "ticket":
        await openTicket(tx, { title: op.title, description: op.description, category: op.category, priority: op.priority, requesterId: op.requesterId, neededBy: op.neededBy });
        break;
      case "history":
        await tx.roleHistory.create({ data: { ...op.data, source: isSystem(actor) ? actor.id : "PEOPLE_PAGE", changedById: personId(actor) } });
        break;
      case "notify":
        await tx.notification.create({ data: { employeeId: op.employeeId, text: op.text.slice(0, 1000) } });
        break;
    }
  }
  // Last, when everyone has their new manager and role.
  if (moved.length) await tellApprovers(tx, moved, { moved: true });
}

async function apply(
  action: "jml_join" | "jml_rejoin" | "jml_move" | "jml_leave" | "jml_last_day",
  actor: Actor,
  input: unknown,
  plan: (c: OrgTx) => Promise<Plan>,
  subjectId: string | null,
): Promise<JmlResult & { employeeId?: string }> {
  const db = dbFor(actor.org.id);
  // The audit log names an employee. For HR events and dates that's the person changed, and the action says which.
  const log = async (tx: OrgTx | null, subjectId: string | null | undefined, outcome: AuditEntry["outcome"], detail: string) => {
    const c = tx ?? db;
    // Someone who isn't in this company can't be named in its log (nothing was changed either).
    const who = personId(actor) ?? (subjectId ? (await c.employee.findUnique({ where: { id: subjectId }, select: { id: true } }))?.id : null);
    if (!who) return;
    const entry: AuditEntry = { actorId: who, subjectId, action: isSystem(actor) ? `${action}:${actor.id.toLowerCase()}` : action, input: input as object, outcome, detail };
    await (tx ? writeAudit(tx, actor.org.id, entry) : writeAuditAlone(actor.org.id, entry));
  };
  try {
    return await db.$transaction(async (tx) => {
      const p = await plan(tx); // planned again on the state right now, not the one the preview saw
      const created = p.ops.find((o) => o.t === "create")?.data.id;
      if (p.errors.length) {
        await log(tx, subjectId, "DENIED_BY_POLICY", p.errors.join(" "));
        return { ok: false, message: p.errors.join(" "), changes: [] };
      }
      await run(tx, actor, p.ops);
      // In the same transaction: the change and its record are saved together, or neither is.
      await log(tx, subjectId ?? created, "SUCCESS", p.changes.join("; "));
      return { ok: true, message: "Done.", changes: p.changes, employeeId: created };
    }, { timeout: 60_000, maxWait: 10_000 }); // a manager of a thousand people takes a while
  } catch (err) {
    await log(null, subjectId, "ERROR", "Something went wrong, so nothing was changed.").catch(() => {});
    throw err;
  }
}

export const applyJoin = (actor: Actor, input: JoinInput) => apply(input.rejoinId ? "jml_rejoin" : "jml_join", actor, input, (c) => planJoin(c, actor, input), input.rejoinId ?? null);
export const applyMove = (actor: Actor, input: MoveInput) => apply("jml_move", actor, input, (c) => planMove(c, actor, input), input.employeeId);
export const applyLeave = (actor: Actor, input: LeaveInput) => apply("jml_leave", actor, input, (c) => planLeave(c, actor, input), input.employeeId);
export const applyLastDay = (actor: Actor, input: LastDayInput) => apply("jml_last_day", actor, input, (c) => planLastDay(c, actor, input), input.employeeId);

/** What the DATES job runs. Each looks at the date again inside its transaction, in case an admin just changed it. */
export const applyStart = (org: CurrentUser["org"], employeeId: string) => apply("jml_join", schedule(org), { employeeId }, (c) => planStart(c, schedule(org), employeeId), employeeId);
export const applyEnd = (org: CurrentUser["org"], employeeId: string) => apply("jml_leave", schedule(org), { employeeId }, (c) => planEnd(c, schedule(org), employeeId), employeeId);
