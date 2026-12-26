// A company's own setup: offices, departments, apps and their rules, and who its admins are.
// Only company admins may change it. Every change, and every refused try, goes in the audit log.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change as recorded, refuse, type Result } from "@/lib/change";
import type { OrgTx, Prisma } from "@/lib/db";
import { hashHrKey, newHrKey } from "@/lib/auth/hr-key";
import type { Risk, Role } from "@/lib/domain";
import { addDays, DAY_MS, isTimeZone, readDay, sayDay, todayFor } from "@/lib/days";
import { HERE_OR_COMING } from "@/lib/jml";
import { APPROVER_ROLES } from "@/lib/permissions";
import { label } from "@/lib/text";
import { resetClocks } from "@/lib/ticket-clock";
import { readTime } from "@/lib/work-time";

export type { Result };

const change = (actor: CurrentUser, action: string, input: object, run: (tx: OrgTx) => Promise<string>) =>
  recorded(actor, action, input, { notAllowed: actor.orgAdmin ? null : "Only company admins can change these settings.", timeoutMs: 60_000 }, run);

/** "New Delhi" → "NEW_DELHI". Names without Latin letters get a random id. */
export async function newId(name: string, sep: "_" | "-", taken: (id: string) => Promise<unknown>) {
  const base = name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]+/g, sep).replace(/^[_-]+|[_-]+$/g, "").slice(0, 16) || crypto.randomUUID().slice(0, 8).toUpperCase();
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}${sep}${i}`;
    if (!(await taken(id))) return id;
  }
}

// ---------------------------------------------------------------- Offices and departments

export const addOffice = (actor: CurrentUser, name: string) =>
  change(actor, "settings_office_add", { name }, async (tx) => {
    const id = await newId(name, "_", (x) => tx.office.findFirst({ where: { id: x } }));
    await tx.office.create({ data: { id, name } });
    return `Added the ${name} office.`;
  });

export const removeOffice = (actor: CurrentUser, id: string) =>
  change(actor, "settings_office_remove", { id }, async (tx) => {
    const office = (await tx.office.findFirst({ where: { id } })) ?? refuse("That office doesn't exist.");
    const people = await tx.employee.count({ where: { location: id, ...HERE_OR_COMING } });
    if (people) refuse(`${people} ${people === 1 ? "person works" : "people work"} in ${office.name}. Move them first.`);
    if ((await tx.office.count()) === 1) refuse("Keep at least one office.");
    await tx.office.deleteMany({ where: { id } });
    return `Removed the ${office.name} office.`;
  });

export const addDepartment = (actor: CurrentUser, name: string) =>
  change(actor, "settings_department_add", { name }, async (tx) => {
    const id = await newId(name, "_", (x) => tx.department.findFirst({ where: { id: x } }));
    await tx.department.create({ data: { id, name } });
    return `Added the ${name} department.`;
  });

export const removeDepartment = (actor: CurrentUser, id: string) =>
  change(actor, "settings_department_remove", { id }, async (tx) => {
    const dept = (await tx.department.findFirst({ where: { id } })) ?? refuse("That department doesn't exist.");
    if (id === "IT") refuse("Keep the IT department: your IT admins belong to it.");
    // People who left still point to their department, so it has to stay for their record.
    const people = await tx.employee.count({ where: { departmentId: id } });
    if (people) refuse(`${dept.name} has ${people} ${people === 1 ? "person" : "people"} (including anyone who left), so it can't be removed.`);
    const apps = await tx.appDepartment.count({ where: { departmentId: id } });
    if (apps) refuse(`${apps} app rule(s) name ${dept.name}. Change those apps first.`);
    await tx.department.deleteMany({ where: { id } });
    return `Removed the ${dept.name} department.`;
  });

// ---------------------------------------------------------------- Apps and their rules

export type AppInput = { id: string | null; name: string; description: string; risk: Risk; allStaff: boolean; needsInstall: boolean; departmentIds: string[] };

export const saveApp = (actor: CurrentUser, input: AppInput) =>
  change(actor, "settings_app_save", input, async (tx) => {
    const { id, departmentIds, ...fields } = input;
    const wanted = fields.allStaff ? [] : [...new Set(departmentIds)];
    if (!fields.allStaff && !wanted.length) refuse("Choose who can ask for it: everyone, or at least one department.");
    if ((await tx.department.count({ where: { id: { in: wanted } } })) !== wanted.length) refuse("One of those departments doesn't exist.");

    let appId = id;
    if (appId) {
      const before = (await tx.app.findFirst({ where: { id: appId } })) ?? refuse("That app doesn't exist.");
      await tx.app.updateMany({ where: { id: before.id }, data: fields });
      await tx.appDepartment.deleteMany({ where: { appId: before.id } });
      // Requests already waiting follow the stricter rule too, or raising the risk would miss them.
      if (fields.risk === "HIGH") await tx.approval.updateMany({ where: { appId: before.id, status: "PENDING" }, data: { needsItReview: true } });
    } else {
      appId = (await newId(fields.name, "-", (x) => tx.app.findFirst({ where: { id: x.toLowerCase() } }))).toLowerCase();
      await tx.app.create({ data: { id: appId, ...fields } });
    }
    await tx.appDepartment.createMany({ data: wanted.map((departmentId) => ({ appId: appId!, departmentId })) });
    return `${id ? "Changed" : "Added"} ${fields.name}: ${fields.risk.toLowerCase()} risk, for ${fields.allStaff ? "everyone" : wanted.join(", ")}.`;
  });

export const removeApp = (actor: CurrentUser, id: string) =>
  change(actor, "settings_app_remove", { id }, async (tx) => {
    const app = (await tx.app.findFirst({ where: { id }, include: { _count: { select: { grants: true, approvals: true, installTickets: true } } } })) ?? refuse("That app doesn't exist.");
    if (app._count.grants) refuse(`${app._count.grants} ${app._count.grants === 1 ? "person has" : "people have"} ${app.name}, so it can't be removed.`);
    if (app._count.approvals || app._count.installTickets) refuse(`${app.name} has past requests, so it stays for the record.`);
    await tx.appDepartment.deleteMany({ where: { appId: id } });
    await tx.app.deleteMany({ where: { id } });
    return `Removed ${app.name}.`;
  });

// ---------------------------------------------------------------- Company admins

export const setOrgAdmin = (actor: CurrentUser, employeeId: string, on: boolean) =>
  change(actor, "settings_admin", { employeeId, on }, async (tx) => {
    const e = await tx.employee.findUnique({ where: { id: employeeId } });
    if (!e?.active) return refuse("That person isn't an active employee.");
    if (!on && (await tx.employee.count({ where: { orgAdmin: true, active: true, id: { not: e.id } } })) === 0) {
      refuse("This is the last company admin. Make someone else one first.");
    }
    // A link made before they were an admin may have come from an IT admin, who can't invite company admins.
    if (on && !e.orgAdmin) await tx.invite.deleteMany({ where: { employeeId } });
    await tx.employee.update({ where: { id: e.id }, data: { orgAdmin: on } });
    return on ? `${e.name} is now a company admin.` : `${e.name} is no longer a company admin.`;
  });

/** Decides requests from people who have no manager. Null = nobody, so an IT admin does it. */
export const setBackupApprover = (actor: CurrentUser, employeeId: string | null) =>
  change(actor, "settings_backup_approver", { employeeId }, async (tx) => {
    const e = employeeId ? await tx.employee.findUnique({ where: { id: employeeId } }) : null;
    if (employeeId && !e?.active) return refuse("That person isn't an active employee.");
    if (e && !APPROVER_ROLES.includes(e.role as Role)) return refuse(`${e.name} can't approve requests yet. Change their role to Manager on the People page first.`);
    await saveSetup(tx, { backupApproverId: e?.id ?? null });
    return e ? `${e.name} now decides requests from people without a manager.` : "There's no backup approver any more. IT admins decide those requests.";
  });

/** The company's one setup row, made the first time something is saved in it. */
export async function saveSetup(tx: OrgTx, data: Partial<Omit<Prisma.CompanySetupUncheckedCreateInput, "orgId" | "id">>) {
  if (!(await tx.companySetup.updateMany({ data })).count) await tx.companySetup.create({ data });
}

/** Decides when a day starts and ends, and when IT works. */
export const setTimeZone = (actor: CurrentUser, timeZone: string) =>
  change(actor, "settings_time_zone", { timeZone }, async (tx) => {
    if (!isTimeZone(timeZone)) refuse("Choose a time zone from the list.");
    await saveSetup(tx, { timeZone });
    return `The company's time zone is now ${timeZone}.${await moved(tx)}`;
  });

/** For an office somewhere else. Null = the same as the company. */
export const setOfficeTimeZone = (actor: CurrentUser, input: { officeId: string; timeZone: string | null }) =>
  change(actor, "settings_office_time_zone", input, async (tx) => {
    if (input.timeZone && !isTimeZone(input.timeZone)) refuse("Choose a time zone from the list.");
    const office = await tx.office.findFirst({ where: { id: input.officeId } });
    if (!office) return refuse("That office doesn't exist any more.");
    await tx.office.updateMany({ where: { id: office.id }, data: { timeZone: input.timeZone } });
    return input.timeZone ? `${office.name} is now on ${input.timeZone} time.` : `${office.name} now uses the company's time zone.`;
  });

// ---------------------------------------------------------------- Working hours, holidays and time limits

/** Works out the open tickets again, and says so if any of them got another time. */
async function moved(tx: OrgTx) {
  const n = await resetClocks(tx);
  return n ? ` ${n} open ${n === 1 ? "ticket has" : "tickets have"} a new due time.` : "";
}

/** `from` and `until` like "09:00". Until "00:00" means midnight at the end of the day. */
export const setWorkHours = (actor: CurrentUser, input: { days: number[]; from: string; until: string }) =>
  change(actor, "settings_work_hours", input, async (tx) => {
    const days = [...new Set(input.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    const [from, end] = [readTime(input.from), readTime(input.until)];
    if (!days.length) refuse("Choose at least one working day.");
    if (from === null || end === null) return refuse("Enter when the working day starts and ends.");
    const until = end || 1440;
    if (until - from < 60) refuse("The working day has to end at least an hour after it starts.");
    await saveSetup(tx, { workDays: days.join(","), workFrom: from, workUntil: until });
    return `Working hours are now ${input.from} to ${input.until}, ${days.length} ${days.length === 1 ? "day" : "days"} a week.${await moved(tx)}`;
  });

const MAX_CLOSED = 31; // days in one go

/** One day off, or several in a row. */
export const addHoliday = (actor: CurrentUser, input: { name: string; from: string; until?: string }) =>
  change(actor, "settings_holiday_add", input, async (tx) => {
    const name = label(input.name, 60);
    const [from, until] = [readDay(input.from), readDay(input.until || input.from)];
    if (name.length < 2) refuse("Enter the holiday's name.");
    if (!from || !until) return refuse("Choose a real date.");
    if (until < from) refuse("The last day can't be before the first day.");
    const count = Math.round((+until - +from) / DAY_MS) + 1;
    if (count > MAX_CLOSED) refuse(`Add at most ${MAX_CLOSED} days at once.`);
    const today = await todayFor(tx);
    if (from < addDays(today, -366) || until > addDays(today, 3 * 366)) refuse("Choose a date within the next three years.");
    const days = Array.from({ length: count }, (_, i) => addDays(from, i));
    const known = new Set((await tx.holiday.findMany({ where: { day: { gte: from, lte: until } } })).map((h) => +h.day));
    const fresh = days.filter((d) => !known.has(+d));
    if (!fresh.length) refuse(count === 1 ? "That day is already a holiday." : "Those days are already holidays.");
    await tx.holiday.createMany({ data: fresh.map((day) => ({ day, name })) });
    return `Added ${name}, ${fresh.length === 1 ? sayDay(fresh[0]) : `${fresh.length} days`}.${await moved(tx)}`;
  });

export const removeHoliday = (actor: CurrentUser, id: string) =>
  change(actor, "settings_holiday_remove", { id }, async (tx) => {
    const h = await tx.holiday.findUnique({ where: { id } });
    if (!h) return refuse("That holiday is already gone.");
    await tx.holiday.delete({ where: { id } });
    return `Removed ${h.name}, ${sayDay(h.day)}.${await moved(tx)}`;
  });

export type LimitsInput = { urgent: number | null; high: number | null; medium: number | null; low: number | null; allHours: boolean };
/** Hours for each priority. Null = no limit. */
export const setLimits = (actor: CurrentUser, input: LimitsInput) =>
  change(actor, "settings_time_limits", input, async (tx) => {
    const bad = [input.urgent, input.high, input.medium, input.low].some((h) => h !== null && (!Number.isInteger(h) || h < 1 || h > 1000));
    if (bad) refuse("Enter whole hours, from 1 to 1000. Leave it empty for no limit.");
    await saveSetup(tx, { hoursUrgent: input.urgent, hoursHigh: input.high, hoursMedium: input.medium, hoursLow: input.low, urgentAllHours: input.allHours });
    return `Saved the time limits.${await moved(tx)}`;
  });

// ---------------------------------------------------------------- The HR system's key

/** Makes the company's HR key, replacing any earlier one. It's returned once and never stored. */
export async function makeHrKey(actor: CurrentUser): Promise<Result & { key?: string }> {
  const key = newHrKey();
  const r = await change(actor, "settings_hr_key", {}, async (tx) => {
    const { count } = await tx.hrKey.deleteMany();
    await tx.hrKey.create({ data: { keyHash: hashHrKey(key), createdById: actor.id } });
    return count ? "Made a new HR key. The old one stopped working." : "Made an HR key.";
  });
  return r.ok ? { ...r, key } : r;
}

export const removeHrKey = (actor: CurrentUser) =>
  change(actor, "settings_hr_key_remove", {}, async (tx) => {
    if (!(await tx.hrKey.deleteMany()).count) refuse("There's no HR key to remove.");
    return "Removed the HR key. Your HR system can't make changes any more.";
  });
