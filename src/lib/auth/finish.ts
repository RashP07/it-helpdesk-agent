import "server-only";
import { REASONS, acceptInvite, signInWith, type Identity, type Reason } from "./accounts";
import { signUpOpen } from "./mode";
import { writeNewCompany, writeSession, type Intent } from "./session";

export const isReason = (r: unknown): r is Reason => typeof r === "string" && Object.hasOwn(REASONS, r);

/** Where to show a problem: the page they started from. */
export const backTo = (intent: Intent, error: Reason) =>
  `${intent.kind === "invite" ? `/invite/${encodeURIComponent(intent.token)}` : `/${intent.kind}`}?error=${error}`;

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
