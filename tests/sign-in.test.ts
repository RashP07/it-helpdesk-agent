import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real sign-in code, from button to session, with two stand-ins: Next's cookies and redirects, and
// a fake Google and Microsoft that answer over fetch and sign with their own keys.

const jar = new Map<string, string>();
class Redirect extends Error { constructor(public to: string) { super(`redirect ${to}`); } }
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
  headers: async () => new Headers({ host: "app.test" }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
vi.mock("next/cache", () => ({ io: async () => {}, revalidatePath: () => {} }));

import { GET } from "@/app/api/auth/callback/[provider]/route";
import { TEST_ISSUER, createInvite, readInvite, resetSignIn, userForSession } from "@/lib/auth/accounts";
import { continueWith, continueWithTestAccount, signInAs, startCompany } from "@/lib/auth/actions";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { runTool } from "@/lib/agent/run-tool";
import { appUrl } from "@/lib/auth/app-url";
import { readSession } from "@/lib/auth/session";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { applyLeave, applyMove, hrSync } from "@/lib/jml";
import { addDepartment, addOffice, removeApp, removeDepartment, removeOffice, saveApp, setOrgAdmin } from "@/lib/settings";

const TENANT = "11111111-1111-1111-1111-111111111111";
const HOSTS = {
  google: { server: "https://accounts.google.com", issuer: "https://accounts.google.com", advertised: "https://accounts.google.com" },
  microsoft: { server: "https://login.microsoftonline.com", issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`, advertised: "https://login.microsoftonline.com/{tenantid}/v2.0" },
};
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(claims: object, key = keys.privateKey) {
  const body = `${b64({ alg: "RS256", kid: "k1" })}.${b64(claims)}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(key).toString("base64url")}`;
}

let answer: { idToken: string; tokenCalls: URLSearchParams[] };
const fakeProvider = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const host = Object.values(HOSTS).find((h) => h.server === url.origin)!;
  if (url.pathname.endsWith("openid-configuration")) {
    return Response.json({
      issuer: host.advertised, authorization_endpoint: `${host.server}/authorize`, token_endpoint: `${host.server}/token`, jwks_uri: `${host.server}/keys`,
      response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
    });
  }
  if (url.pathname === "/keys") return Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] });
  answer.tokenCalls.push(new URLSearchParams(String(init?.body)));
  return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 60, id_token: answer.idToken });
};

type Who = { sub: string; email: string; email_verified?: boolean; name?: string };
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const goes = async (p: Promise<unknown>) => { try { await p; } catch (e) { if (e instanceof Redirect) return e.to; throw e; } throw new Error("no redirect"); };

/** Clicks the button, then comes back from the provider. `tamper` changes what comes back. */
async function trip(provider: "google" | "microsoft", goal: Record<string, string>, who: Who, tamper: { claims?: object; key?: typeof keys.privateKey; state?: string; via?: string } = {}) {
  const away = new URL(await goes(continueWith(form({ provider, ...goal }))));
  const now = Math.floor(Date.now() / 1000);
  answer = {
    tokenCalls: [],
    idToken: jwt({
      iss: HOSTS[provider].issuer, aud: `${provider}-id`, iat: now, exp: now + 300, nonce: away.searchParams.get("nonce"),
      ...(provider === "google" ? { email_verified: true } : { tid: TENANT }), ...who, ...tamper.claims,
    }, tamper.key),
  };
  const back = `?code=abc&state=${tamper.state ?? away.searchParams.get("state")}`;
  const via = tamper.via ?? provider;
  return { away, back, to: await goes(GET(new Request(`https://app.test/api/auth/callback/${via}${back}`), { params: Promise.resolve({ provider: via }) })) };
}

let meera: CurrentUser, nora: CurrentUser, priya: CurrentUser, otherIt: CurrentUser;
const acme = dbFor("acme");

/** A fresh Acme employee and a working invite for them. */
async function invited(over: { orgAdmin?: boolean } = {}) {
  const id = randomUUID();
  const email = `t${id.slice(0, 8)}@acme.test`;
  await acme.employee.create({ data: { id, email, name: "Test Person", title: "Tester", location: "LONDON", departmentId: "ENG", ...over } });
  const { token } = await createInvite(meera, id);
  return { id, email, token: token! };
}
const accountOf = (employeeId: string) => allCompaniesDb.account.findFirst({ where: { employeeId } });
const signedInAs = async () => (await userForSession(await readSession()))?.id ?? null;

beforeAll(async () => {
  [meera, nora, priya] = (await Promise.all([loadUser({ orgId: "acme", email: "meera.iyer@acme.test" }), loadUser({ orgId: "globex", email: "nora.olsen@globex.test" }), loadUser({ orgId: "acme", email: "priya.sharma@acme.test" })])) as CurrentUser[];
  const it = await acme.employee.findFirstOrThrow({ where: { role: "IT_ADMIN", orgAdmin: false } });
  otherIt = (await loadUser({ id: it.id }))!;
});
beforeEach(() => {
  jar.clear();
  vi.stubGlobal("fetch", fakeProvider);
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const [k, v] of Object.entries({ GOOGLE_CLIENT_ID: "google-id", GOOGLE_CLIENT_SECRET: "x", MICROSOFT_CLIENT_ID: "microsoft-id", MICROSOFT_CLIENT_SECRET: "x", APP_URL: "https://app.test" })) vi.stubEnv(k, v);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the trip to Google and back", () => {
  it("connects an invited person, and signs them in by account from then on", async () => {
    const p = await invited();
    const g = { sub: randomUUID(), email: p.email.toUpperCase() };
    const first = await trip("google", { kind: "invite", token: p.token }, g);
    expect(first.away.origin + first.away.pathname).toBe("https://accounts.google.com/authorize");
    expect(first.away.searchParams.get("redirect_uri")).toBe("https://app.test/api/auth/callback/google");
    expect(first.away.searchParams.get("code_challenge_method")).toBe("S256");
    expect(answer.tokenCalls[0].get("code_verifier")).toBeTruthy();
    expect(first.to).toBe("/chat");
    expect(await signedInAs()).toBe(p.id);

    // Later their email changes at Google. It's still the same account, so it's still them.
    jar.clear();
    expect((await trip("google", { kind: "login" }, { ...g, email: "renamed@acme.test" })).to).toBe("/chat");
    expect(await signedInAs()).toBe(p.id);
  });

  it.each([
    ["a forged signature", { key: otherKeys.privateKey }],
    ["a token meant for another app", { claims: { aud: "someone-else" } }],
    ["a token from another issuer", { claims: { iss: "https://evil.test" } }],
    ["an expired token", { claims: { exp: 1000, iat: 900 } }],
    ["someone else's sign-in (wrong nonce)", { claims: { nonce: "other" } }],
    ["a link an attacker made (wrong state)", { state: "attacker" }],
    ["an answer for the other provider", { via: "microsoft" }],
  ])("refuses %s", async (_, tamper) => {
    const p = await invited();
    const { to } = await trip("google", { kind: "invite", token: p.token }, { sub: randomUUID(), email: p.email }, tamper);
    expect(to).toMatch(/error=sign_in_failed/);
    expect(await signedInAs()).toBeNull();
    expect(await accountOf(p.id)).toBeNull();
  });

  it("refuses the same answer twice, and an answer nobody asked for", async () => {
    const p = await invited();
    const { back } = await trip("google", { kind: "invite", token: p.token }, { sub: randomUUID(), email: p.email });
    jar.delete("helpdesk_session");
    const again = () => goes(GET(new Request(`https://app.test/api/auth/callback/google${back}`), { params: Promise.resolve({ provider: "google" }) }));
    expect(await again()).toBe("/login?error=sign_in_failed");
    jar.clear();
    expect(await again()).toBe("/login?error=sign_in_failed");
    expect(await signedInAs()).toBeNull();
  });

  it("one kind of cookie can't stand in for another", async () => {
    await trip("google", { kind: "signup" }, { sub: randomUUID(), email: "someone@new.test" });
    jar.set("helpdesk_session", jar.get("helpdesk_new_company")!);
    expect(await readSession()).toEqual({});
  });

  it("a live app must state its own address", () => {
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(() => appUrl("evil.test")).toThrow(/APP_URL/);
  });
});

describe("a stranger", () => {
  it("can't sign in, even with an employee's own email", async () => {
    const { to } = await trip("google", { kind: "login" }, { sub: randomUUID(), email: "meera.iyer@acme.test" });
    expect(to).toBe("/login?error=no_account");
    expect(await signedInAs()).toBeNull();
  });

  it("can't use an invite meant for someone else, and doesn't use it up", async () => {
    const p = await invited();
    const { to } = await trip("google", { kind: "invite", token: p.token }, { sub: randomUUID(), email: "stranger@acme.test" });
    expect(to).toMatch(/error=wrong_email/);
    expect(await readInvite(p.token)).toMatchObject({ email: p.email });
  });

  it("can't claim an email Google hasn't verified", async () => {
    const p = await invited();
    const { to } = await trip("google", { kind: "invite", token: p.token }, { sub: randomUUID(), email: p.email, email_verified: false });
    expect(to).toMatch(/error=unverified/);
  });

  it("can't use the demo page or a test account outside development", async () => {
    const p = await invited();
    for (const mode of ["production", "test"]) {
      vi.stubEnv("NODE_ENV", mode);
      vi.stubEnv("DEMO_SIGN_IN", "on");
      expect(await goes(signInAs(form({ employeeId: meera.id })))).toBe("/login?error=not_connected");
      expect(await goes(continueWithTestAccount(form({ kind: "invite", token: p.token, email: p.email })))).toMatch(/error=not_connected/);
    }
    expect(await signedInAs()).toBeNull();
    // Sessions made in development don't work in a live app that shares the same secret and database.
    expect(await userForSession({ employeeId: meera.id })).toBeNull();
    const noraTest = await allCompaniesDb.account.findFirstOrThrow({ where: { issuer: TEST_ISSUER, employeeId: nora.id } });
    expect(await userForSession({ employeeId: nora.id, accountId: noraTest.id })).toBeNull();
    vi.stubEnv("NODE_ENV", "development");
    expect((await userForSession({ employeeId: nora.id, accountId: noraTest.id }))?.id).toBe(nora.id);
  });
});

describe("Microsoft", () => {
  it("connects a work account, then refuses one from a different organisation", async () => {
    const [a, b] = [await invited(), await invited()];
    expect((await trip("microsoft", { kind: "invite", token: a.token }, { sub: randomUUID(), email: a.email })).to).toBe("/chat");
    const evil = "22222222-2222-2222-2222-222222222222";
    const r = await trip("microsoft", { kind: "invite", token: b.token }, { sub: randomUUID(), email: b.email }, { claims: { tid: evil, iss: `https://login.microsoftonline.com/${evil}/v2.0` } });
    expect(r.to).toMatch(/error=wrong_tenant/);
    const mixed = await trip("microsoft", { kind: "invite", token: b.token }, { sub: randomUUID(), email: b.email }, { claims: { tid: evil } });
    expect(mixed.to).toMatch(/error=sign_in_failed/);
  });
});

describe("invites", () => {
  it("work once, and only the newest one", async () => {
    const p = await invited();
    const { token: newer } = await createInvite(meera, p.id);
    expect(await readInvite(p.token)).toBeNull();
    const sub = randomUUID();
    expect((await trip("google", { kind: "invite", token: newer! }, { sub, email: p.email })).to).toBe("/chat");
    jar.clear();
    expect((await trip("google", { kind: "invite", token: newer! }, { sub: randomUUID(), email: p.email })).to).toMatch(/error=bad_invite/);
    expect((await accountOf(p.id))?.subject).toBe(sub);
  });

  it("stop working when they expire or the person leaves", async () => {
    const [a, b] = [await invited(), await invited()];
    await acme.invite.updateMany({ where: { employeeId: a.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await readInvite(a.token)).toBeNull();
    expect((await applyLeave(meera, { employeeId: b.id })).ok).toBe(true);
    expect(await readInvite(b.token)).toBeNull();
  });

  it("are stored only as a hash", async () => {
    const p = await invited();
    expect(JSON.stringify(await acme.invite.findMany())).not.toContain(p.token);
    expect(JSON.stringify(await acme.auditLog.findMany({ where: { action: "invite_create" } }))).not.toContain(p.token);
  });

  it("can't be made by employees, by another company, or by an IT admin for a company admin", async () => {
    const p = await invited();
    const boss = await invited({ orgAdmin: true });
    expect((await createInvite(priya, p.id)).ok).toBe(false);
    expect((await createInvite(nora, p.id)).ok).toBe(false);
    expect((await createInvite(otherIt, p.id)).ok).toBe(true);
    expect((await createInvite(otherIt, boss.id)).message).toMatch(/company admin/);
  });

  it("one account can't become two people", async () => {
    const [a, b] = [await invited(), await invited()];
    const sub = randomUUID();
    await trip("google", { kind: "invite", token: a.token }, { sub, email: a.email });
    expect((await trip("google", { kind: "invite", token: b.token }, { sub, email: b.email })).to).toMatch(/error=account_taken/);
    expect(await readInvite(b.token)).not.toBeNull();
  });
});

describe("ending someone's sign-in", () => {
  it("a reset or leaving ends open sessions at once", async () => {
    const [a, b] = [await invited(), await invited()];
    const subs = [randomUUID(), randomUUID()];
    await trip("google", { kind: "invite", token: a.token }, { sub: subs[0], email: a.email });
    expect((await resetSignIn(otherIt, a.id)).ok).toBe(false);
    expect((await resetSignIn(nora, a.id)).ok).toBe(false);
    expect(await signedInAs()).toBe(a.id);
    expect((await resetSignIn(meera, a.id)).ok).toBe(true);
    expect(await signedInAs()).toBeNull();
    await trip("google", { kind: "invite", token: b.token }, { sub: subs[1], email: b.email });
    await applyLeave(meera, { employeeId: b.id });
    expect(await signedInAs()).toBeNull();
    expect(await accountOf(b.id)).toBeNull();
    expect((await trip("google", { kind: "login" }, { sub: subs[1], email: b.email })).to).toBe("/login?error=no_account");
  });

  it("IT admins can't change or remove a company admin, and the last one can't go", async () => {
    const boss = await invited({ orgAdmin: true });
    expect((await applyLeave(otherIt, { employeeId: boss.id })).message).toMatch(/company admin/);
    expect((await applyMove(otherIt, { employeeId: boss.id, title: "Gone", role: "EMPLOYEE", departmentId: "ENG", managerId: null })).message).toMatch(/company admin/);
    for (const e of await acme.employee.findMany({ where: { orgAdmin: true, id: { not: boss.id } } })) if (e.id !== meera.id) await setOrgAdmin(meera, e.id, false);
    expect((await applyLeave(meera, { employeeId: boss.id })).ok).toBe(true);
    expect((await setOrgAdmin(meera, meera.id, false)).message).toMatch(/last company admin/);
    expect((await applyLeave(hrSync(meera.org), { employeeId: meera.id })).message).toMatch(/last company admin/);
  });
});

describe("a new company", () => {
  const details = { company: "Northwind", name: "Asha Rao", title: "Founder", office: "Mumbai" };

  it("starts with one admin who sees nothing of anyone else's", async () => {
    const who = { sub: randomUUID(), email: "asha@northwind.test", name: "Asha" };
    expect((await trip("google", { kind: "signup" }, who)).to).toBe("/signup/company");
    expect(await signedInAs()).toBeNull();
    expect((await startCompany({ errors: {} }, form({ ...details, company: "" }))).errors.company).toBeTruthy();
    expect(await goes(startCompany({ errors: {} }, form(details)))).toBe("/home");
    const asha = (await userForSession(await readSession()))!;
    expect(asha).toMatchObject({ role: "IT_ADMIN", orgAdmin: true, org: { name: "Northwind" }, email: "asha@northwind.test" });
    const db = dbFor(asha.org.id);
    expect([await db.employee.count(), await db.app.count(), await db.ticket.count(), await db.office.count()]).toEqual([1, 0, 0, 1]);
    expect((await createInvite(asha, priya.id)).ok).toBe(false);

    // The form can't be sent twice, and signing up again just signs them in.
    expect(await goes(startCompany({ errors: {} }, form(details)))).toMatch(/^\/signup/);
    expect((await trip("google", { kind: "signup" }, who)).to).toBe("/chat");
    expect(await allCompaniesDb.organization.count({ where: { name: "Northwind" } })).toBe(1);
  });

  it("can't be made without signing in first, or when sign-up is off", async () => {
    expect(await goes(startCompany({ errors: {} }, form(details)))).toMatch(/^\/signup/);
    await trip("google", { kind: "signup" }, { sub: randomUUID(), email: "x@y.test" });
    vi.stubEnv("COMPANY_SIGNUP", "off");
    expect(await goes(startCompany({ errors: {} }, form(details)))).toBe("/signup?error=signup_closed");
    vi.stubEnv("COMPANY_SIGNUP", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(await goes(continueWith(form({ provider: "google", kind: "signup" })))).toBe("/signup?error=signup_closed");
  });
});

describe("company settings", () => {
  const app = { id: null, name: "Miro", description: "Whiteboards", risk: "MEDIUM" as const, allStaff: false, needsInstall: false, departmentIds: ["ENG"] };

  it("only a company admin can change them", async () => {
    for (const who of [priya, otherIt]) {
      expect((await addOffice(who, "Paris")).ok).toBe(false);
      expect((await saveApp(who, app)).ok).toBe(false);
      expect((await setOrgAdmin(who, who.id, true)).ok).toBe(false);
    }
    expect(await acme.office.count({ where: { name: "Paris" } })).toBe(0);
  });

  it("can't reach another company", async () => {
    expect((await setOrgAdmin(meera, nora.id, false)).ok).toBe(false);
    expect((await removeOffice(meera, "GLX_OSLO")).ok).toBe(false);
    expect((await removeApp(meera, "globex-vault")).ok).toBe(false);
    expect((await loadUser({ id: nora.id }))?.orgAdmin).toBe(true);
    expect(await dbFor("globex").office.count()).toBe(2);
  });

  it("adds and removes offices and departments, but not ones in use", async () => {
    expect((await addOffice(meera, "New Delhi")).ok).toBe(true);
    expect((await addOffice(meera, "New Delhi")).message).toMatch(/already used/);
    expect((await addOffice(meera, "東京")).ok).toBe(true);
    expect((await removeOffice(meera, "NEW_DELHI")).ok).toBe(true);
    expect((await removeOffice(meera, "LONDON")).message).toMatch(/Move them first/);
    expect((await addDepartment(meera, "Legal")).ok).toBe(true);
    expect((await removeDepartment(meera, "LEGAL")).ok).toBe(true);
    expect((await removeDepartment(meera, "IT")).ok).toBe(false);
    expect((await removeDepartment(meera, "ENG")).ok).toBe(false);
  });

  it("adds an app, and raising its risk covers requests already waiting", async () => {
    expect((await saveApp(meera, { ...app, departmentIds: [] })).ok).toBe(false);
    expect((await saveApp(meera, { ...app, departmentIds: ["NOPE"] })).ok).toBe(false);
    expect((await saveApp(meera, app)).ok).toBe(true);
    const apps = (await runTool("list_apps", {}, { user: meera })).data as { app: string; use: string }[];
    expect(apps.find((a) => a.app === "Miro")!.use).toMatch(/nothing to install/);
    expect(apps.find((a) => a.app === "Figma")!.use).toMatch(/installed by IT/);
    const e = await invited();
    const waiting = await acme.approval.create({ data: { requesterId: e.id, approverId: meera.id, appId: "miro", reason: "x" } });
    expect((await saveApp(meera, { ...app, id: "miro", risk: "HIGH" })).ok).toBe(true);
    expect((await acme.approval.findUniqueOrThrow({ where: { id: waiting.id } })).needsItReview).toBe(true);
    expect((await removeApp(meera, "miro")).message).toMatch(/past requests/);
  });
});
