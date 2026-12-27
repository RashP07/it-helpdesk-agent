// Small corrections to someone's record, made by an IT admin or company admin: name, email, number, and
// which apps they already have. Job changes, joining and leaving are in jml.ts.

import type { CurrentUser } from "@/lib/auth/load-user";
import { change, refuse, type Result } from "@/lib/change";
import { emailChanged, writeEmails } from "@/lib/email";
import type { Risk } from "@/lib/domain";
import type { OrgTx } from "@/lib/db";
import { canOpenPage } from "@/lib/permissions";
import { openInstall } from "@/lib/tickets";
import { EMAIL, label } from "@/lib/text";

const peopleAdmin = (actor: CurrentUser) => (canOpenPage(actor, "people") ? null : "Only IT admins and company admins can change people's records.");

/**
 * Whether this admin may change that person's email. Sign-in codes go to that email, so whoever changes it can
 * decide who gets in as that person. That's why it's as strict as resetting a sign-in.
 */
export function emailChangeProblem(actor: Pick<CurrentUser, "id" | "orgAdmin">, e: { id: string; name: string; orgAdmin: boolean; account: unknown }) {
  if (e.id === actor.id) return "You can't change your own email here: you'd be signed out. Ask another admin.";
  if (e.orgAdmin && !actor.orgAdmin) return `${e.name} is a company admin. Only another company admin can change their record.`;
  if (e.account && !actor.orgAdmin) return `${e.name} already signs in with the old email. Only a company admin can change it.`;
  return null;
}

/** A new email ends the old sign-in and its open sessions. They come back in with a code sent to the new one. */
export async function endSignIn(tx: OrgTx, employeeId: string) {
  const { count } = await tx.account.deleteMany({ where: { employeeId } });
  await tx.invite.deleteMany({ where: { employeeId } });
  return count > 0;
}

export type EditInput = { employeeId: string; name: string; email: string; employeeNumber: string | null };

/** Works for people who have left too, so an old email can be freed for someone new. */
export const editPerson = (actor: CurrentUser, input: EditInput): Promise<Result> =>
  change(actor, "person_edit", input, { notAllowed: peopleAdmin(actor), clash: "Someone else already has that email or employee number." }, async (tx) => {
    const e = (await tx.employee.findUnique({ where: { id: input.employeeId }, include: { account: true } })) ?? refuse("This person isn't in your company.");
    if (e.orgAdmin && !actor.orgAdmin) refuse(`${e.name} is a company admin. Only another company admin can change their record.`);
    const name = label(input.name);
    const email = input.email.trim().toLowerCase();
    const employeeNumber = label(input.employeeNumber ?? "", 40) || null;
    if (name.length < 2) refuse("Enter the person's full name.");
    if (!EMAIL.test(email)) refuse("Enter a valid work email.");

    const done: string[] = [];
    if (name !== e.name) done.push(`Name: ${e.name} → ${name}`);
    if (employeeNumber !== e.employeeNumber) done.push(`Employee number: ${e.employeeNumber ?? "none"} → ${employeeNumber ?? "none"}`);
    if (email !== e.email) {
      const problem = emailChangeProblem(actor, e);
      if (problem) refuse(problem);
      done.push(`Email: ${e.email} → ${email}`);
    }
    if (!done.length) refuse("Nothing changed.");
    await tx.employee.update({ where: { id: e.id }, data: { name, email, employeeNumber } });
    if (email !== e.email && (await endSignIn(tx, e.id))) {
      await writeEmails(tx, [emailChanged(actor.org.name, e, actor.name)]);
      done.push("signed out, now signs in with the new email");
    }
    return `${done.join("; ")}.`;
  });

// ---------------------------------------------------------------- Apps they already have

/** Why this admin can't record that this person has this app, or null. Recording skips the approvals, so it has limits. */
export function recordProblem(actor: Pick<CurrentUser, "id" | "orgAdmin">, employeeId: string, app: { name: string; risk: string }) {
  if ((app.risk as Risk) === "LOW") return null;
  if (employeeId === actor.id) return `Another admin has to record that you have ${app.name}.`;
  if ((app.risk as Risk) === "HIGH" && !actor.orgAdmin) return `${app.name} is high risk, so only a company admin can record who has it.`;
  return null;
}

/** They have the app already, from before this system. No approval, no install ticket. */
export const recordApp = (actor: CurrentUser, input: { employeeId: string; appId: string }): Promise<Result> =>
  change(actor, "access_record", input, { notAllowed: peopleAdmin(actor), clash: "They already have that app." }, async (tx) => {
    const e = await tx.employee.findUnique({ where: { id: input.employeeId } });
    if (!e?.active) return refuse("This person isn't an active employee.");
    const app = (await tx.app.findFirst({ where: { id: input.appId } })) ?? refuse("That app doesn't exist.");
    const problem = recordProblem(actor, e.id, app);
    if (problem) refuse(problem);
    await tx.grant.create({ data: { employeeId: e.id, appId: app.id, source: "RECORDED" } });
    const open = await tx.approval.findFirst({ where: { requesterId: e.id, appId: app.id, status: "PENDING" }, select: { id: true } });
    const waiting = await tx.approval.updateMany({
      where: { requesterId: e.id, appId: app.id, status: "PENDING" },
      data: { status: "DENIED", decisionNote: "Not needed: they already have it", decidedById: actor.id, decidedAt: new Date() },
    });
    return { message: `Recorded that ${e.name} has ${app.name}.${waiting.count ? " Their waiting request was closed." : ""}`, about: { requestId: open?.id } };
  });

export const removeAppAccess = (actor: CurrentUser, input: { employeeId: string; appId: string }): Promise<Result> =>
  change(actor, "access_remove", input, { notAllowed: peopleAdmin(actor) }, async (tx) => {
    const g = await tx.grant.findUnique({ where: { employeeId_appId: input }, include: { app: true, employee: true } });
    if (!g) return refuse("They don't have that app.");
    if (g.employee.orgAdmin && !actor.orgAdmin) refuse(`${g.employee.name} is a company admin. Only another company admin can do this.`);
    await tx.grant.deleteMany({ where: input });
    const install = await openInstall(tx, input.employeeId, input.appId);
    if (install) await tx.ticket.update({ where: { id: install.id }, data: { status: "CLOSED", resolvedAt: new Date(), closedAs: "NOT_NEEDED", closeNote: "Not needed: access removed" } });
    await tx.notification.create({ data: { employeeId: input.employeeId, text: `${actor.name} removed your ${g.app.name} access.` } });
    return { message: `Removed ${g.app.name} from ${g.employee.name}.`, about: { ticketId: install?.id, requestId: g.source.startsWith("APPROVAL:") ? g.source.slice(9) : null } };
  });
