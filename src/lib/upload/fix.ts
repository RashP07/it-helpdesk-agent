// The "to fix" list: what an upload couldn't settle by itself. Items are grouped by what the file said, so
// "Rahul S." written for 40 people is one answer, not forty.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { everyRow } from "@/lib/db";
import { followManager, run } from "@/lib/jml";
import { APPROVER_ROLES, canOpenPage } from "@/lib/permissions";
import type { Role } from "@/lib/domain";

const admin = (actor: CurrentUser) => (canOpenPage(actor, "people") ? null : "Only IT admins and company admins can fix the lists.");
const GONE = "These were fixed already. Reload the page.";

/** Gives everyone in these items this manager. People it can't work for are named and stay in the list. */
export const fixManagers = (actor: CurrentUser, input: { itemIds: string[]; managerId: string }): Promise<Result> =>
  change(actor, "fix_managers", input, { notAllowed: admin(actor), timeoutMs: 60_000 }, async (tx) => {
    const items = await everyRow((p) => tx.fixItem.findMany({ where: { id: { in: input.itemIds }, kind: "MANAGER" }, include: { employee: true }, orderBy: { id: "asc" }, ...p }));
    if (!items.length) refuse(GONE);
    const m = await tx.employee.findUnique({ where: { id: input.managerId } });
    if (!m?.active) return refuse("Choose someone who works here.");
    if (!APPROVER_ROLES.includes(m.role as Role)) refuse(`${m.name} isn't a manager. Change their role to Manager first.`);
    const above = new Set([m.id]);
    for (let at = m.managerId; at && !above.has(at);) { above.add(at); at = (await tx.employee.findUnique({ where: { id: at } }))?.managerId ?? null; }
    const skipped: string[] = [], done: typeof items = [];
    for (const item of items) {
      const e = item.employee!;
      if (!e.active || e.id === actor.id || (e.orgAdmin && !actor.orgAdmin) || above.has(e.id)) { skipped.push(e.name); continue; }
      done.push(item);
      if (e.managerId === m.id) continue;
      await tx.employee.update({ where: { id: e.id }, data: { managerId: m.id } });
      await tx.roleHistory.create({
        data: {
          employeeId: e.id, event: "MOVED", source: "UPLOAD", changedById: actor.id, oldTitle: e.title, newTitle: e.title, oldRole: e.role, newRole: e.role,
          oldDepartmentId: e.departmentId, newDepartmentId: e.departmentId, oldLocation: e.location, newLocation: e.location, oldManagerId: e.managerId, newManagerId: m.id,
        },
      });
    }
    if (!done.length) refuse(`${m.name} can't be the manager of ${skipped.slice(0, 3).join(", ")}: they'd report to each other, or it's your own or a company admin's record.`);
    await run(tx, actor, await followManager(tx, done.map((i) => i.employeeId!)));
    await tx.fixItem.deleteMany({ where: { id: { in: done.map((i) => i.id) } } });
    return `${m.name} is now the manager of ${done.length} ${done.length === 1 ? "person" : "people"}.${skipped.length ? ` Not changed: ${skipped.slice(0, 5).join(", ")}.` : ""}`;
  });

export const fixOwners = (actor: CurrentUser, input: { itemIds: string[]; ownerId: string }): Promise<Result> =>
  change(actor, "fix_owners", input, { notAllowed: admin(actor) }, async (tx) => {
    const items = await tx.fixItem.findMany({ where: { id: { in: input.itemIds }, kind: "OWNER" } });
    if (!items.length) refuse(GONE);
    const owner = await tx.employee.findUnique({ where: { id: input.ownerId } });
    if (!owner?.active && !owner?.startsOn) return refuse("Choose someone who works here.");
    await tx.device.updateMany({ where: { id: { in: items.map((i) => i.deviceId!) } }, data: { ownerId: owner.id } });
    await tx.fixItem.deleteMany({ where: { id: { in: items.map((i) => i.id) } } });
    return `${owner.name} now has ${items.length} ${items.length === 1 ? "device" : "devices"} from the list.`;
  });

export const dismissFixes = (actor: CurrentUser, itemIds: string[]): Promise<Result> =>
  change(actor, "fix_dismiss", { itemIds }, { notAllowed: admin(actor) }, async (tx) => {
    const items = await tx.fixItem.findMany({ where: { id: { in: itemIds } } });
    if (!items.length) refuse(GONE);
    await tx.fixItem.deleteMany({ where: { id: { in: itemIds } } });
    return { message: `Took ${items.length} ${items.length === 1 ? "item" : "items"} off the list.`, record: { items: items.map((i) => `${i.upload} row ${i.line}, ${i.about}: ${i.problem}`).slice(0, 200) } };
  });
