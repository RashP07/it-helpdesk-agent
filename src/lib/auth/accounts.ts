// Who may come in, and as whom. Two kinds of proof reach this file:
//
//   a code sent to a work email (codes.ts) proves "I can read this inbox":
//     companiesOf     the companies that have this email on their list of people
//     enterCompany    comes in as that person
//   a Google or Microsoft account (oidc.ts), only if its keys are filled in:
//     signInWith      already connected to someone → they're in
//     acceptInvite    opens an invite link         → connected to the invited person, once
//
//   createCompany     either one starts a new company and becomes its first company admin
//
// Typing an email proves nothing. Only a code that was sent there does.
// Runs before we know the company, so it may look across companies. Everything it writes for an
// existing company goes through dbFor().

import { randomUUID } from "node:crypto";
import { writeAudit, writeAuditAlone, type AuditEntry } from "@/lib/audit";
import { allCompaniesDb, dbFor, isUniqueClash, type OrgTx } from "@/lib/db";
import { sayDay } from "@/lib/days";
import { SESSION_TTL_SECONDS } from "./cookie";
import { hashToken as hash, INVITE_DAYS, makeInvite } from "./invites";
import { REASONS, type Reason } from "./reasons";
import { loadUser, type CurrentUser } from "./load-user";
import { demoSignInOn } from "./mode";

export type Identity = {
  /** Together these name one account for good. */
  issuer: string;
  subject: string;
  email: string;
  /** Has the provider checked the email belongs to them? Google says so. Microsoft doesn't promise it. */
  emailVerified: boolean;
  name: string;
};

/** Someone who signs in with codes sent to their work email. The account's subject is then their own employee id. */
export const EMAIL_ISSUER = "email";
const GOOGLE = "https://accounts.google.com";
const MICROSOFT = "https://login.microsoftonline.com/";

export type SessionData = { employeeId?: string; accountId?: string; /** When they signed in, in milliseconds. */ at?: number };

export { REASONS, type Reason };

const clean = (email: string) => email.trim().toLowerCase();

const findAccount = (i: Identity) =>
  allCompaniesDb.account.findUnique({ where: { issuer_subject: { issuer: i.issuer, subject: i.subject } }, include: { employee: { select: { active: true } } } });

/** The session for a returning account, or null if nobody is connected to it. */
export async function signInWith(identity: Identity): Promise<SessionData | null> {
  const account = await findAccount(identity);
  return account?.employee.active ? { employeeId: account.employeeId, accountId: account.id } : null;
}

// ---------------------------------------------------------------- With a work email

export type Membership = { employeeId: string; company: string; /** Has signed in there before. */ joined: boolean };

/** Every company that has this email on its list of people. Call it only with an email someone proved is theirs. */
export async function companiesOf(email: string): Promise<Membership[]> {
  const people = await allCompaniesDb.employee.findMany({
    where: { email: clean(email), active: true }, orderBy: [{ org: { name: "asc" } }, { id: "asc" }], take: 50,
    select: { id: true, org: { select: { name: true } }, account: { select: { id: true } } },
  });
  return people.map((p) => ({ employeeId: p.id, company: p.org.name, joined: !!p.account }));
}

/** Comes in as one of those people. Everything is checked again here: the id may come from a form. */
export async function enterCompany(email: string, employeeId: string): Promise<{ session: SessionData } | { error: Reason }> {
  const found = await allCompaniesDb.employee.findUnique({ where: { id: employeeId }, select: { orgId: true } });
  if (!found) return { error: "not_on_list" };
  const db = dbFor(found.orgId);
  const enter = () => db.$transaction(async (tx) => {
    const e = await tx.employee.findUnique({ where: { id: employeeId }, include: { account: true } });
    if (!e?.active || e.email !== clean(email)) return { error: "not_on_list" as const };
    if (e.account) return { session: { employeeId, accountId: e.account.id } };
    const account = await tx.account.create({ data: { employeeId, issuer: EMAIL_ISSUER, subject: employeeId, email: e.email } });
    await tx.invite.deleteMany({ where: { employeeId } }); // they're in, so the link has done its work
    await writeAudit(tx, found.orgId, { actorId: employeeId, action: "first_sign_in", input: {}, outcome: "SUCCESS", detail: `${e.name} signed in for the first time, with ${e.email}` });
    return { session: { employeeId, accountId: account.id } };
  });
  try {
    return await enter();
  } catch (err) {
    if (isUniqueClash(err)) return enter(); // two windows at once: the other one just made the account
    throw err;
  }
}

/**
 * The person behind a session cookie, checked on every request. Resetting someone's sign-in deletes
 * their account row, which ends their open sessions too. A session without an account came from the
 * demo page, and counts only where the demo page exists. Admins sign in again after a working day, however
 * long their cookie lasts: also someone who became an admin since.
 */
export async function userForSession(s: SessionData): Promise<CurrentUser | null> {
  if (!s.employeeId) return null;
  if (s.accountId) {
    const account = await allCompaniesDb.account.findUnique({ where: { id: s.accountId } });
    if (!account || account.employeeId !== s.employeeId) return null;
  } else if (!demoSignInOn()) return null;
  const user = await loadUser({ id: s.employeeId });
  const admin = user && (user.orgAdmin || user.role === "IT_ADMIN");
  return admin && s.at && Date.now() - s.at > SESSION_TTL_SECONDS * 1000 ? null : user;
}

// ---------------------------------------------------------------- Invites

type Result = { ok: boolean; message: string };

async function audit(actor: CurrentUser, action: string, input: object, result: Result, tx?: OrgTx) {
  const entry: AuditEntry = { actorId: actor.id, action, input, outcome: result.ok ? "SUCCESS" : "DENIED_BY_POLICY", detail: result.message };
  await (tx ? writeAudit(tx, actor.org.id, entry) : writeAuditAlone(actor.org.id, entry));
}

/** Makes a one-time link for one employee. It replaces any earlier link. The link is returned once and never stored. */
export async function createInvite(actor: CurrentUser, employeeId: string): Promise<Result & { token?: string }> {
  const db = dbFor(actor.org.id);
  const refuse = async (message: string) => {
    await audit(actor, "invite_create", { employeeId }, { ok: false, message });
    return { ok: false, message };
  };
  if (actor.role !== "IT_ADMIN" && !actor.orgAdmin) return refuse("Only IT admins and company admins can invite people.");
  const e = await db.employee.findUnique({ where: { id: employeeId }, include: { account: true } });
  if (e?.startsOn && !e.active) return refuse(`${e.name} starts on ${sayDay(e.startsOn)}. You can invite them from that day.`);
  if (!e || !e.active) return refuse("This person isn't an active employee.");
  if (e.account) return refuse(`${e.name} already signs in with their own account.`);
  if (e.orgAdmin && !actor.orgAdmin) return refuse(`${e.name} is a company admin. Only a company admin can invite them.`);

  const message = `Invite link made for ${e.name}. It works once, for ${INVITE_DAYS} days.`;
  const token = await db.$transaction(async (tx) => {
    await audit(actor, "invite_create", { employeeId }, { ok: true, message }, tx);
    return makeInvite(tx, employeeId, actor.id);
  });
  return { ok: true, message, token };
}

async function openInvite(token: string) {
  const invite = await allCompaniesDb.invite.findUnique({ where: { tokenHash: hash(token) }, include: { org: true, employee: true } });
  return invite && invite.expiresAt > new Date() && invite.employee.active ? invite : null;
}

/** What the invite page shows. Null for a wrong, used or expired link: they all look the same. */
export async function readInvite(token: string) {
  const invite = await openInvite(token);
  return invite && { employeeId: invite.employeeId, company: invite.org.name, name: invite.employee.name, email: invite.employee.email };
}

/** Connects the account to the invited person. The link and the email must both fit. */
export async function acceptInvite(token: string, identity: Identity): Promise<{ session: SessionData } | { error: Reason }> {
  const invite = await openInvite(token);
  if (!invite) return { error: "bad_invite" };
  if (identity.issuer === GOOGLE && !identity.emailVerified) return { error: "unverified" };
  if (clean(identity.email) !== clean(invite.employee.email)) return { error: "wrong_email" };

  const db = dbFor(invite.orgId);
  // Any Microsoft organisation can put any email on an account. So once someone here uses Microsoft,
  // the others must come from that same organisation (its id is part of the issuer).
  if (identity.issuer.startsWith(MICROSOFT)) {
    const other = await db.account.findFirst({ where: { issuer: { startsWith: MICROSOFT, not: identity.issuer } } });
    if (other) return { error: "wrong_tenant" };
  }
  try {
    return await db.$transaction(async (tx) => {
      // Deleting it is what uses it up: of two people clicking at once, only one deletes a row.
      if ((await tx.invite.deleteMany({ where: { id: invite.id } })).count !== 1) return { error: "bad_invite" as const };
      const account = await tx.account.create({ data: { employeeId: invite.employeeId, issuer: identity.issuer, subject: identity.subject, email: clean(identity.email) } });
      await writeAudit(tx, invite.orgId, { actorId: invite.employeeId, action: "invite_accept", input: {}, outcome: "SUCCESS", detail: `${invite.employee.name} connected ${account.email}` });
      return { session: { employeeId: invite.employeeId, accountId: account.id } };
    });
  } catch (err) {
    if (isUniqueClash(err)) return { error: "account_taken" };
    throw err;
  }
}

/** Signs someone out everywhere (a lost or stolen laptop). They come back with a code; to keep someone out, change their email or offboard them. */
export async function resetSignIn(actor: CurrentUser, employeeId: string): Promise<Result> {
  const db = dbFor(actor.org.id);
  const e = await db.employee.findUnique({ where: { id: employeeId } });
  const refusal = !actor.orgAdmin ? "Only a company admin can reset someone's sign-in."
    : !e ? "This person isn't in your company."
    : e.id === actor.id ? "You can't reset your own sign-in: you'd lock yourself out. Ask another company admin."
    : null;
  const result = refusal ? { ok: false, message: refusal } : { ok: true, message: `${e!.name} was signed out everywhere. To come back they need a new code, sent to ${e!.email}.` };
  await db.$transaction(async (tx) => {
    if (!refusal) {
      await tx.account.deleteMany({ where: { employeeId } });
      await tx.invite.deleteMany({ where: { employeeId } });
    }
    await audit(actor, "sign_in_reset", { employeeId }, result, tx);
  });
  return result;
}

// ---------------------------------------------------------------- New company

const STARTER_DEPARTMENTS = [
  { id: "IT", name: "IT" }, // the code needs this one: IT admins work here
  { id: "ENG", name: "Engineering" },
  { id: "SALES", name: "Sales" },
  { id: "MKT", name: "Marketing" },
  { id: "HR", name: "Human Resources" },
  { id: "FIN", name: "Finance" },
];

/** Addresses anyone can get: sharing one says nothing about working together. */
const PUBLIC_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.in", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com", "zoho.com", "rediffmail.com"]);
/** Microsoft puts all personal accounts in this one tenant. */
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

/**
 * Has a colleague already set up their company here? Only yes or no: never which company or who. A code or
 * Google has checked the email, and Microsoft names the organisation, so nobody can ask this about a company they aren't in.
 */
export async function colleagueIsHere(identity: Identity): Promise<boolean> {
  if (identity.issuer.startsWith(MICROSOFT)) {
    if (identity.issuer.includes(PERSONAL_TENANT)) return false;
    return (await allCompaniesDb.account.count({ where: { issuer: identity.issuer } })) > 0;
  }
  const domain = clean(identity.email).split("@")[1] ?? "";
  if (!identity.emailVerified || !domain || PUBLIC_MAIL.has(domain)) return false;
  return (await allCompaniesDb.account.count({ where: { email: { endsWith: `@${domain}` } } })) > 0;
}

export type NewCompany = { company: string; name: string; title: string; office: string; /** Left out: UTC, until Settings says otherwise. */ timeZone?: string };

/** Creates the company and its first person, who is both its company admin and its IT admin: all or nothing. */
export async function createCompany(identity: Identity, input: NewCompany): Promise<{ session: SessionData } | { error: Reason }> {
  if (identity.issuer === GOOGLE && !identity.emailVerified) return { error: "unverified" };
  // One email can sign in to several companies, so without this it could make any number of them.
  if (identity.issuer === EMAIL_ISSUER && (await allCompaniesDb.account.count({ where: { email: clean(identity.email), employee: { is: { orgAdmin: true } } } })) >= 3) return { error: "too_many_companies" };
  const orgId = randomUUID();
  const employeeId = randomUUID();
  const own = <T extends object>(row: T) => ({ orgId, ...row });
  try {
    return await allCompaniesDb.$transaction(async (tx) => {
      await tx.organization.create({ data: { id: orgId, name: input.company } });
      if (input.timeZone) await tx.companySetup.create({ data: own({ timeZone: input.timeZone }) });
      await tx.department.createMany({ data: STARTER_DEPARTMENTS.map(own) });
      await tx.office.create({ data: own({ id: "MAIN", name: input.office }) });
      await tx.employee.create({
        data: own({ id: employeeId, email: clean(identity.email), name: input.name, title: input.title, role: "IT_ADMIN", orgAdmin: true, location: "MAIN", departmentId: "IT" }),
      });
      const account = await tx.account.create({ data: own({ employeeId, issuer: identity.issuer, subject: identity.issuer === EMAIL_ISSUER ? employeeId : identity.subject, email: clean(identity.email) }) });
      await tx.roleHistory.create({
        data: own({ employeeId, event: "JOINED", newTitle: input.title, newRole: "IT_ADMIN", newDepartmentId: "IT", newLocation: "MAIN", source: "SIGN_UP", changedById: employeeId }),
      });
      await writeAudit(tx, orgId, { actorId: employeeId, action: "company_create", input, outcome: "SUCCESS", detail: `${input.name} created ${input.company}` });
      return { session: { employeeId, accountId: account.id } };
    });
  } catch (err) {
    if (isUniqueClash(err)) return { error: "account_taken" };
    throw err;
  }
}
