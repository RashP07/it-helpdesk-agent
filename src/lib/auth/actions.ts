"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { allCompaniesDb } from "@/lib/db";
import { isTimeZone, modernZone } from "@/lib/days";
import { EMAIL } from "@/lib/text";
import { EMAIL_ISSUER, REASONS, colleagueIsHere, createCompany, enterCompany, readInvite, type Reason } from "./accounts";
import { checkCode, networkOf, sendCode } from "./codes";
import { isDemoUser } from "./demo-users";
import { backTo, finishWithEmail } from "./finish";
import { demoSignInOn, signUpOpen } from "./mode";
import { appUrl } from "./app-url";
import { beginSignIn, isConfigured, isProvider } from "./oidc";
import { clearCodeTrip, clearNewCompany, clearSession, isKnownBrowser, readCodeTrip, readNewCompany, writeCodeTrip, waitFor, writeSession, writeTrip, type Intent } from "./session";

const Goal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("login") }),
  z.object({ kind: z.literal("signup") }),
  z.object({ kind: z.literal("invite"), token: z.string().min(20).max(100) }),
]);

function intentOf(form: FormData): Intent {
  const parsed = Goal.safeParse({ kind: form.get("kind"), token: form.get("token") ?? undefined });
  return parsed.success ? parsed.data : { kind: "login" };
}

/** "Continue with Google" / "Continue with Microsoft": off to the provider, who sends them to /api/auth/callback. */
export async function continueWith(form: FormData) {
  const intent = intentOf(form);
  const provider = form.get("provider");
  if (!isProvider(provider) || !isConfigured(provider)) redirect(backTo(intent, "not_connected"));
  if (intent.kind === "signup" && !signUpOpen()) redirect(backTo(intent, "signup_closed"));

  let to: string;
  try {
    const { url, handshake } = await beginSignIn(provider, appUrl((await headers()).get("host")));
    await writeTrip({ handshake, intent });
    to = url;
  } catch (err) {
    console.error(`Could not start ${provider} sign-in:`, err instanceof Error ? err.message : err);
    to = backTo(intent, "sign_in_failed");
  }
  redirect(to);
}

export type CodeForm = { error?: Reason };

/** Sends a code to this email and remembers, in this browser only, that we're waiting for it. */
async function askFor(email: string, intent: Intent): Promise<Reason | null> {
  const before = await readCodeTrip();
  if (before?.email === email && waitFor(before) > 0) {
    await writeCodeTrip({ ...before, intent });
    return "too_soon";
  }
  const r = await sendCode({ email, known: await isKnownBrowser(email), network: networkOf(await headers()), previousId: before?.id });
  if (!r.ok) return r.error;
  await writeCodeTrip({ id: r.id, email, intent, sentAt: Date.now(), shown: r.shown });
  return null;
}

/** Step 1: the email. For an invite it's the invited person's own, whatever the form says. */
export async function askForCode(_: CodeForm, form: FormData): Promise<CodeForm> {
  const intent = intentOf(form);
  if (intent.kind === "signup" && !signUpOpen()) return { error: "signup_closed" };
  const invite = intent.kind === "invite" ? await readInvite(intent.token) : null;
  if (intent.kind === "invite" && !invite) return { error: "bad_invite" };
  const email = (invite?.email ?? String(form.get("email") ?? "")).trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) return { error: "bad_email" };
  const error = await askFor(email, intent);
  // Asked again too soon for the same email: the code that's on its way still works.
  if (error && error !== "too_soon") return { error };
  redirect("/login/code");
}

export async function sendAnotherCode(): Promise<CodeForm> {
  const trip = await readCodeTrip();
  if (!trip) redirect("/login?error=code_expired");
  return { error: (await askFor(trip.email, trip.intent)) ?? undefined };
}

/** Step 2: the code. */
export async function enterCode(_: CodeForm, form: FormData): Promise<CodeForm> {
  const trip = await readCodeTrip();
  if (!trip) redirect("/login?error=code_expired");
  const code = String(form.get("code") ?? "").replace(/\D/g, "");
  if (code.length !== 6) return { error: "code_wrong" };
  const r = await checkCode({ id: trip.id, email: trip.email, code });
  if (!r.ok) return { error: r.error };
  await clearCodeTrip();
  redirect(await finishWithEmail(trip.email, trip.intent, form.get("stay") === "on"));
}

/** Step 3, only when it isn't clear which company they mean. */
export async function chooseCompany(form: FormData) {
  const who = await readNewCompany();
  if (who?.issuer !== EMAIL_ISSUER) redirect("/login?error=sign_in_failed");
  const r = await enterCompany(who.email, String(form.get("employeeId") ?? "").slice(0, 64));
  if ("error" in r) redirect(`/login?error=${r.error}`);
  await clearNewCompany();
  await writeSession(r.session, who.stay);
  redirect("/chat");
}

const text = (label: string) => z.string().trim().min(2, `Enter ${label}.`).max(80, "Use at most 80 characters.");
const Company = z.object({ company: text("your company's name"), name: text("your full name"), title: text("your job title"), office: text("your main office"), timeZone: z.string().max(64).transform(modernZone).refine(isTimeZone).optional().catch(undefined) });
export type CompanyForm = { errors: Partial<Record<keyof z.infer<typeof Company>, string>>; message?: string };

export async function startCompany(_: CompanyForm, form: FormData): Promise<CompanyForm> {
  const identity = await readNewCompany();
  if (!identity) redirect("/signup?error=sign_in_failed");
  if (!signUpOpen()) redirect("/signup?error=signup_closed");
  const parsed = Company.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    return { errors: Object.fromEntries(parsed.error.issues.map((i) => [i.path[0], i.message])) };
  }
  if (form.get("anyway") !== "on" && (await colleagueIsHere(identity))) {
    return { errors: {}, message: "Someone with an email from your company is already here. Tick the box if you want a separate company anyway." };
  }
  const r = await createCompany(identity, parsed.data);
  if ("error" in r) return { errors: {}, message: REASONS[r.error] };
  await clearNewCompany();
  await writeSession(r.session, identity.stay);
  redirect("/home");
}

/** Demo sign-in: pick one of the demo employees. Refused outside development, whoever calls it. */
export async function signInAs(form: FormData) {
  if (!demoSignInOn()) redirect("/login?error=not_connected");
  const id = z.string().min(1).max(64).safeParse(form.get("employeeId"));
  const employee = id.success ? await allCompaniesDb.employee.findUnique({ where: { id: id.data } }) : null;
  if (!employee || !employee.active || !isDemoUser(employee)) redirect("/login?error=invalid");
  await writeSession({ employeeId: employee.id });
  redirect("/chat");
}

export async function signOut() {
  await clearSession();
  redirect("/login");
}
