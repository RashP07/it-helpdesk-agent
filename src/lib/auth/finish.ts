import "server-only";
import { EMAIL_ISSUER, REASONS, acceptInvite, companiesOf, enterCompany, readInvite, signInWith, type Identity, type Reason } from "./accounts";
import { signUpOpen } from "./mode";
import { rememberBrowser, writeNewCompany, writeSession, type Intent } from "./session";

export const isReason = (r: unknown): r is Reason => typeof r === "string" && Object.hasOwn(REASONS, r);

/** Where to show a problem: the page they started from. */
export const backTo = (intent: Intent, error: Reason) =>
  `${intent.kind === "invite" ? `/invite/${encodeURIComponent(intent.token)}` : `/${intent.kind}`}?error=${error}`;

/** They typed the code, so this inbox is theirs. Do what they came for, and return the page to go to next. */
export async function finishWithEmail(email: string, intent: Intent, stay: boolean): Promise<string> {
  await rememberBrowser(email);
  const companies = await companiesOf(email);
  const invite = intent.kind === "invite" ? await readInvite(intent.token) : null;
  // Straight in when there's no doubt: they opened that company's invite, or it's the only one and they've been there.
  const sure = invite && companies.some((c) => c.employeeId === invite.employeeId) ? invite.employeeId
    : intent.kind !== "signup" && companies.length === 1 && companies[0].joined ? companies[0].employeeId : null;
  if (sure) {
    const r = await enterCompany(email, sure);
    if ("error" in r) return `/login?error=${r.error}`;
    await writeSession(r.session, stay);
    return "/chat";
  }
  // Anyone can type any email in their list of people. So the first time, a person says yes to the company themselves.
  await writeNewCompany({ issuer: EMAIL_ISSUER, subject: email, email, emailVerified: true, name: "", stay });
  return intent.kind === "signup" && !companies.length && signUpOpen() ? "/signup/company" : "/login/company";
}

/** We know which account they hold. Do what they came for, and return the page to go to next. */
export async function finishSignIn(identity: Identity, intent: Intent): Promise<string> {
  if (intent.kind === "invite") {
    const r = await acceptInvite(intent.token, identity);
    if ("error" in r) return backTo(intent, r.error);
    await writeSession(r.session);
    return "/chat";
  }
  // Someone who already belongs to a company goes there, even from the sign-up page.
  const session = await signInWith(identity);
  if (session) {
    await writeSession(session);
    return "/chat";
  }
  if (intent.kind === "login") return backTo(intent, "no_account");
  if (!signUpOpen()) return backTo(intent, "signup_closed");
  await writeNewCompany(identity);
  return "/signup/company";
}
