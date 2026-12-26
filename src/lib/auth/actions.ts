"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { allCompaniesDb } from "@/lib/db";
import { REASONS, TEST_ISSUER, colleagueIsHere, createCompany } from "./accounts";
import { isDemoUser } from "./demo-users";
import { backTo, finishSignIn } from "./finish";
import { demoSignInOn, signUpOpen } from "./mode";
import { appUrl } from "./app-url";
import { beginSignIn, isConfigured, isProvider } from "./oidc";
import { clearNewCompany, clearSession, readNewCompany, writeSession, writeTrip, type Intent } from "./session";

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

/** Development only: stands in for Google, so the pages can be tried before Google is connected. */
export async function continueWithTestAccount(form: FormData) {
  const intent = intentOf(form);
  if (!demoSignInOn()) redirect(backTo(intent, "not_connected"));
  const email = z.string().trim().toLowerCase().email().max(200).safeParse(form.get("email"));
  if (!email.success) redirect(backTo(intent, "sign_in_failed"));
  redirect(await finishSignIn({ issuer: TEST_ISSUER, subject: email.data, email: email.data, emailVerified: true, name: "" }, intent));
}

const text = (label: string) => z.string().trim().min(2, `Enter ${label}.`).max(80, "Use at most 80 characters.");
const Company = z.object({ company: text("your company's name"), name: text("your full name"), title: text("your job title"), office: text("your main office") });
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
    return { errors: {}, message: "Someone from your organisation is already here. Tick the box if you want a separate company anyway." };
  }
  const r = await createCompany(identity, parsed.data);
  if ("error" in r) return { errors: {}, message: REASONS[r.error] };
  await clearNewCompany();
  await writeSession(r.session);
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
