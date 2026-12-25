// Who may come in, and as whom. Google, Microsoft or a local test account proves "this is account X".
// This file decides what X may do:
//
//   signInWith     X is already connected to someone → they're in
//   acceptInvite   X opens an invite link            → X is connected to the invited person, once
//   createCompany  X starts a new company            → X becomes its first company admin
//
// Nobody gets in on an email alone: a matching email without an invite link is refused.
// Runs before we know the company, so it may look across companies. Everything it writes for an
// existing company goes through dbFor().

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { allCompaniesDb, dbFor, isUniqueClash, type OrgTx } from "@/lib/db";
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

/** The "provider" of accounts made on the sign-in page in development. Worthless in a live app. */
export const TEST_ISSUER = "local-test";
const GOOGLE = "https://accounts.google.com";
const MICROSOFT = "https://login.microsoftonline.com/";
const INVITE_DAYS = 7;

export type SessionData = { employeeId?: string; accountId?: string };

export const REASONS = {
  no_account: "This account isn't connected to anyone yet. Open the invite link from your company's admin, or create a company.",
  bad_invite: "This invite link has expired, was already used, or was replaced by a newer one. Ask your company's admin for a new link.",
  wrong_email: "That account's email doesn't match the invite. Sign in with the email address the invite is for.",
  unverified: "Google hasn't verified this account's email address. Verify it with Google, then try again.",
  wrong_tenant: "That Microsoft account belongs to a different organisation from the rest of your company.",
  account_taken: "That account is already connected to someone else. Use a different account.",
  signup_closed: "Creating a new company is turned off here.",
  sign_in_failed: "The sign-in didn't finish. Please try again.",
  not_connected: "This way of signing in isn't set up yet.",
  invalid: "That person can't be signed in.",
} as const;
export type Reason = keyof typeof REASONS;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const clean = (email: string) => email.trim().toLowerCase();
const usable = (i: Identity) => i.issuer !== TEST_ISSUER || demoSignInOn();

const findAccount = (i: Identity) =>
  allCompaniesDb.account.findUnique({ where: { issuer_subject: { issuer: i.issuer, subject: i.subject } }, include: { employee: { select: { active: true } } } });

/** The session for a returning account, or null if nobody is connected to it. */
export async function signInWith(identity: Identity): Promise<SessionData | null> {
  if (!usable(identity)) return null;
  const account = await findAccount(identity);
  return account?.employee.active ? { employeeId: account.employeeId, accountId: account.id } : null;
}

/**
 * The person behind a session cookie, checked on every request. Resetting someone's sign-in deletes
 * their account row, which ends their open sessions too. A session without an account came from the
 * demo page, and counts only where the demo page exists.
 */
export async function userForSession(s: SessionData): Promise<CurrentUser | null> {
  if (!s.employeeId) return null;
  if (s.accountId) {
    const account = await allCompaniesDb.account.findUnique({ where: { id: s.accountId } });
    if (!account || account.employeeId !== s.employeeId) return null;
    if (account.issuer === TEST_ISSUER && !demoSignInOn()) return null;
  } else if (!demoSignInOn()) return null;
  return loadUser({ id: s.employeeId });
}

// ---------------------------------------------------------------- Invites

type Result = { ok: boolean; message: string };

async function audit(actor: CurrentUser, action: string, input: object, result: Result, c: OrgTx = dbFor(actor.org.id)) {
  await c.auditLog.create({
    data: { actorId: actor.id, action, input: JSON.stringify(input), outcome: result.ok ? "SUCCESS" : "DENIED_BY_POLICY", detail: result.message },
  });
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
  if (!e || !e.active) return refuse("This person isn't an active employee.");
  if (e.account) return refuse(`${e.name} already signs in with their own account.`);
  if (e.orgAdmin && !actor.orgAdmin) return refuse(`${e.name} is a company admin. Only a company admin can invite them.`);

  const token = randomBytes(32).toString("base64url");
  const message = `Invite link made for ${e.name}. It works once, for ${INVITE_DAYS} days.`;
  await db.$transaction(async (tx) => {
    await tx.invite.deleteMany({ where: { employeeId } });
    await tx.invite.create({ data: { employeeId, tokenHash: hash(token), createdById: actor.id, expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000) } });
    await audit(actor, "invite_create", { employeeId }, { ok: true, message }, tx);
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
  return invite && { company: invite.org.name, name: invite.employee.name, email: invite.employee.email };
}

/** Connects the account to the invited person. The link and the email must both fit. */
export async function acceptInvite(token: string, identity: Identity): Promise<{ session: SessionData } | { error: Reason }> {
  const invite = await openInvite(token);
  if (!invite) return { error: "bad_invite" };
  if (!usable(identity)) return { error: "not_connected" };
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
      await tx.auditLog.create({
        data: { actorId: invite.employeeId, action: "invite_accept", input: "{}", outcome: "SUCCESS", detail: `${invite.employee.name} connected ${account.email}` },
      });
      return { session: { employeeId: invite.employeeId, accountId: account.id } };
    });
  } catch (err) {
    if (isUniqueClash(err)) return { error: "account_taken" };
    throw err;
  }
}

/** Disconnects someone's account and signs them out, so they can be invited again (lost or changed account). */
export async function resetSignIn(actor: CurrentUser, employeeId: string): Promise<Result> {
  const db = dbFor(actor.org.id);
  const e = await db.employee.findUnique({ where: { id: employeeId } });
  const refusal = !actor.orgAdmin ? "Only a company admin can reset someone's sign-in."
    : !e ? "This person isn't in your company."
    : e.id === actor.id ? "You can't reset your own sign-in: you'd lock yourself out. Ask another company admin."
    : null;
  const result = refusal ? { ok: false, message: refusal } : { ok: true, message: `${e!.name} was signed out and needs a new invite link.` };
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
 * Has a colleague already set up their company here? Only yes or no: never which company or who. Google has
 * checked the email, and Microsoft names the organisation, so nobody can ask this about a company they aren't in.
 */
export async function colleagueIsHere(identity: Identity): Promise<boolean> {
  if (!usable(identity)) return false;
  if (identity.issuer.startsWith(MICROSOFT)) {
    if (identity.issuer.includes(PERSONAL_TENANT)) return false;
    return (await allCompaniesDb.account.count({ where: { issuer: identity.issuer } })) > 0;
  }
  const domain = clean(identity.email).split("@")[1] ?? "";
  if (!identity.emailVerified || !domain || PUBLIC_MAIL.has(domain)) return false;
  return (await allCompaniesDb.account.count({ where: { issuer: identity.issuer, email: { endsWith: `@${domain}` } } })) > 0;
}

export type NewCompany = { company: string; name: string; title: string; office: string };

/** Creates the company and its first person, who is both its company admin and its IT admin: all or nothing. */
export async function createCompany(identity: Identity, input: NewCompany): Promise<{ session: SessionData } | { error: Reason }> {
  if (!usable(identity)) return { error: "not_connected" };
  if (identity.issuer === GOOGLE && !identity.emailVerified) return { error: "unverified" };
  const orgId = randomUUID();
  const employeeId = randomUUID();
  const own = <T extends object>(row: T) => ({ orgId, ...row });
  try {
    return await allCompaniesDb.$transaction(async (tx) => {
      await tx.organization.create({ data: { id: orgId, name: input.company } });
      await tx.department.createMany({ data: STARTER_DEPARTMENTS.map(own) });
      await tx.office.create({ data: own({ id: "MAIN", name: input.office }) });
      await tx.employee.create({
        data: own({ id: employeeId, email: clean(identity.email), name: input.name, title: input.title, role: "IT_ADMIN", orgAdmin: true, location: "MAIN", departmentId: "IT" }),
      });
      const account = await tx.account.create({ data: own({ employeeId, issuer: identity.issuer, subject: identity.subject, email: clean(identity.email) }) });
      await tx.roleHistory.create({
        data: own({ employeeId, event: "JOINED", newTitle: input.title, newRole: "IT_ADMIN", newDepartmentId: "IT", newLocation: "MAIN", source: "SIGN_UP", changedById: employeeId }),
      });
      await tx.auditLog.create({ data: own({ actorId: employeeId, action: "company_create", input: JSON.stringify(input), outcome: "SUCCESS", detail: `${input.name} created ${input.company}` }) });
      return { session: { employeeId, accountId: account.id } };
    });
  } catch (err) {
    if (isUniqueClash(err)) return { error: "account_taken" };
    throw err;
  }
}
