// The Home page: what's in the company so far, and what's left to set up. Each step looks at the data
// itself, so it ticks by itself and can't be ticked by hand. A step can be skipped.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { dbFor } from "@/lib/db";
import { canOpenPage } from "@/lib/permissions";
import { saveSetup } from "@/lib/settings";
import { STILL_OPEN } from "@/lib/ticket-clock";

type Step = { id: string; title: string; why: string; href: string; adminOnly?: true };
export const STEPS = [
  { id: "people", title: "Bring in your people", why: "Upload the list from your HR system. The agent then knows everyone's department and manager.", href: "/people/upload" },
  { id: "devices", title: "Add your laptops", why: "Then it can tell people if their laptop is under warranty.", href: "/devices/upload" },
  { id: "apps", title: "Add your apps and their rules", why: "Which apps people can ask for, and who approves them.", href: "/settings", adminOnly: true },
  { id: "access", title: "Record who has which app", why: "So it doesn't offer people apps they already have, and access is removed when someone leaves.", href: "/devices/access" },
  { id: "articles", title: "Write your first help article", why: "The agent answers how-to questions only from your own articles.", href: "/articles/new" },
  { id: "backup", title: "Choose a backup approver", why: "Decides requests from people without a manager, such as you.", href: "/settings", adminOnly: true },
  { id: "holidays", title: "Check your working hours and add your holidays", why: "Tickets have time limits that only count your working hours. Without your holidays, IT looks late after every one.", href: "/settings", adminOnly: true },
  { id: "admin", title: "Add a second company admin", why: "If one of you is away or can't open their email, the company isn't locked out.", href: "/settings", adminOnly: true },
  { id: "invite", title: "Get your first 5 people signed in", why: "Everyone on your list can sign in with their work email; an invite tells them. Start with one team. You can invite a department at once.", href: "/people/invite" },
] as const satisfies readonly Step[];
export type StepId = (typeof STEPS)[number]["id"];
export const STEP_IDS = STEPS.map((s) => s.id) as [StepId, ...StepId[]];

const homeOnly = (actor: CurrentUser) => (canOpenPage(actor, "home") ? null : "Only IT admins and company admins can do this.");
const listOf = (skipped: string | undefined) => (skipped ?? "").split(",").filter((s): s is StepId => STEP_IDS.includes(s as StepId));

export async function companyOverview(user: CurrentUser) {
  const db = dbFor(user.org.id);
  const [people, connected, devices, free, tickets, approvals, itReviews, toFix, articles, apps, grants, admins, setup, holidays, late] = await Promise.all([
    db.employee.count({ where: { active: true } }), db.account.count({ where: { employee: { is: { active: true } } } }),
    db.device.count(), db.device.count({ where: { ownerId: null } }),
    db.ticket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }), db.approval.count({ where: { status: "PENDING" } }), db.ticket.count({ where: { status: "AWAITING_APPROVAL" } }),
    db.fixItem.count(), db.article.count(), db.app.count(), db.grant.count(), db.employee.count({ where: { active: true, orgAdmin: true } }), db.companySetup.findFirst(), db.holiday.count(),
    db.ticket.count({ where: { status: { in: STILL_OPEN }, dueAt: { lte: new Date() }, OR: [{ pausedAt: null }, { neededBy: { not: null } }] } }),
  ]);
  const done: Record<StepId, boolean> = {
    people: people > 1, devices: devices > 0, apps: apps > 0, access: grants > 0, articles: articles > 0, backup: !!setup?.backupApproverId, holidays: holidays > 0, admin: admins > 1,
    invite: connected >= 5 || (people > 1 && connected >= people),
  };
  const skipped = listOf(setup?.skipped);
  return {
    counts: { people, connected, devices, free, tickets, late, waiting: approvals + itReviews, toFix, articles },
    steps: STEPS.map((s) => ({ ...s, done: done[s.id], skipped: !done[s.id] && skipped.includes(s.id), locked: "adminOnly" in s && !user.orgAdmin })),
  };
}

export const skipStep = (actor: CurrentUser, input: { step: StepId; skip: boolean }): Promise<Result> =>
  change(actor, "setup_skip", input, { notAllowed: homeOnly(actor) }, async (tx) => {
    const step = STEPS.find((s) => s.id === input.step)!;
    if ("adminOnly" in step && !actor.orgAdmin) refuse("Only a company admin can decide this one.");
    const now = new Set(listOf((await tx.companySetup.findFirst())?.skipped));
    if (input.skip) now.add(input.step); else now.delete(input.step);
    await saveSetup(tx, { skipped: [...now].join(",") });
    return input.skip ? `Skipped “${step.title}”. You can still do it later.` : `“${step.title}” is back on the list.`;
  });
