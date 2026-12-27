import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Signing in with a work email and a code, from the form to the session. Next's cookies and redirects are stand-ins.

const jar = new Map<string, string>();
let network = "10.0.0.1";
class Redirect extends Error { constructor(public to: string) { super(`redirect ${to}`); } }
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (n: string) => void jar.delete(n),
  }),
  headers: async () => new Headers({ host: "app.test", "x-forwarded-for": `1.2.3.4, ${network}` }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
vi.mock("next/cache", () => ({ io: async () => {}, revalidatePath: () => {} }));

import { createInvite, enterCompany, readInvite, resetSignIn, userForSession } from "@/lib/auth/accounts";
import { askForCode, chooseCompany, enterCode, sendAnotherCode, startCompany } from "@/lib/auth/actions";
import { checkCode, networkOf, sendCode } from "@/lib/auth/codes";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { readCodeTrip, readSession, writeCodeTrip } from "@/lib/auth/session";
import { allCompaniesDb, dbFor } from "@/lib/db";
import { deliverEmails } from "@/lib/email";
import { applyLeave } from "@/lib/jml";
import { editPerson } from "@/lib/people";

const acme = dbFor("acme"), globex = dbFor("globex");
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
/** Where an action sent them, or the problem it showed. */
const result = async (p: Promise<unknown>) => { try { return (await p) as { error?: string }; } catch (e) { if (e instanceof Redirect) return e.to; throw e; } };
const ask = (email: string, kind = "login") => result(askForCode({}, form({ kind, email })));
const shown = async () => (await readCodeTrip())!.shown!;
const type = (code: string, more: Record<string, string> = {}) => result(enterCode({}, form({ code, ...more })));
const signIn = async (email: string, kind = "login", more = {}) => { expect(await ask(email, kind)).toBe("/login/code"); return type(await shown(), more); };
const me = async () => userForSession(await readSession());
const wrongOf = (code: string) => (code === "000000" ? "000001" : "000000");
const fresh = () => `e${randomUUID().slice(0, 12)}@mail.test`;

async function person(over: { email?: string; orgAdmin?: boolean; role?: string } = {}, db = acme) {
  const id = randomUUID();
  const email = over.email ?? fresh();
  await db.employee.create({ data: { id, email, name: "Test Person", title: "Tester", location: db === acme ? "LONDON" : "GLX_OSLO", departmentId: "ENG", ...over } });
  return { id, email };
}
/** Someone who has been here before. */
async function regular(over: Parameters<typeof person>[0] = {}) {
  const p = await person(over);
  await enterCompany(p.email, p.id);
  return p;
}

let meera: CurrentUser;
beforeAll(async () => { meera = (await loadUser({ orgId: "acme", email: "meera.iyer@acme.test" }))!; });
beforeEach(async () => {
  jar.clear();
  network = `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  await allCompaniesDb.loginCode.deleteMany();
  vi.stubEnv("NODE_ENV", "development"); // codes are shown instead of emailed
  vi.stubEnv("GOOGLE_CLIENT_ID", ""); vi.stubEnv("COMPANY_SIGNUP", "on");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("signing in with a work email", () => {
  it("the first time they say yes to the company; after that it's straight in", async () => {
    const p = await person();
    expect(await signIn(p.email.toUpperCase())).toBe("/login/company");
    expect(await me()).toBeNull();
    expect(await result(chooseCompany(form({ employeeId: p.id })))).toBe("/chat");
    expect((await me())?.id).toBe(p.id);
    expect(await acme.auditLog.count({ where: { action: "first_sign_in", actorId: p.id } })).toBe(1);
    jar.clear();
    expect(await signIn(p.email)).toBe("/chat");
    expect(await acme.account.count({ where: { employeeId: p.id } })).toBe(1);
  });

  it("an invite takes them straight in, only as the invited person, and is used up", async () => {
    const p = await person();
    const { token } = await createInvite(meera, p.id);
    expect(await result(askForCode({}, form({ kind: "invite", token: token!, email: "thief@evil.test" })))).toBe("/login/code");
    expect((await readCodeTrip())!.email).toBe(p.email); // the form's own email is ignored
    expect(await type(await shown())).toBe("/chat");
    expect((await me())?.id).toBe(p.id);
    expect(await readInvite(token!)).toBeNull();
    expect(await result(askForCode({}, form({ kind: "invite", token: token! })))).toEqual({ error: "bad_invite" });
  });

  it("one person at two companies chooses, and can't choose a third", async () => {
    const a = await regular();
    const b = await person({ email: a.email }, globex);
    expect(await signIn(a.email)).toBe("/login/company");
    expect(await result(chooseCompany(form({ employeeId: meera.id })))).toBe("/login?error=not_on_list");
    expect(await me()).toBeNull();
    expect(await result(chooseCompany(form({ employeeId: b.id })))).toBe("/chat");
    expect((await me())?.org.id).toBe("globex");
  });

  it("someone on nobody's list hears so only after proving the email is theirs", async () => {
    expect(await ask(fresh())).toBe("/login/code");
    expect(await type(await shown())).toBe("/login/company");
    expect(await me()).toBeNull();
  });

  it("the answer is the same for an email we know and one we don't", async () => {
    const p = await regular();
    const known = await ask(p.email); jar.clear();
    expect(await ask(fresh())).toEqual(known);
  });

  it("refuses things that aren't one email address", async () => {
    for (const bad of ["", "priya", "a@b", "a@b.test,c@d.test", "a@b.test\nBcc: x@y.test", `${"a".repeat(200)}@b.test`]) expect(await ask(bad)).toEqual({ error: "bad_email" });
    expect(await allCompaniesDb.loginCode.count()).toBe(0);
  });
});

describe("a code", () => {
  it("works once", async () => {
    const p = await regular();
    await ask(p.email);
    const cookie = jar.get("helpdesk_code")!, code = await shown();
    expect(await type(code)).toBe("/chat");
    jar.clear(); jar.set("helpdesk_code", cookie);
    expect(await type(code)).toEqual({ error: "code_expired" });
    expect(await me()).toBeNull();
  });

  it("works only in the browser that asked", async () => {
    const p = await regular();
    await ask(p.email);
    const code = await shown();
    jar.clear();
    expect(await type(code)).toBe("/login?error=code_expired");
    await ask(fresh()); // the attacker's own browser, with the victim's code
    expect(await type(code === (await shown()) ? wrongOf(code) : code)).toEqual({ error: "code_wrong" });
  });

  it("can't be used for another email, even with its id", async () => {
    const r = await sendCode({ email: fresh(), known: false, network: null });
    if (!r.ok) throw new Error(r.error);
    expect(await checkCode({ id: r.id, email: "meera.iyer@acme.test", code: r.shown! })).toEqual({ ok: false, error: "code_expired" });
  });

  it("stops after 5 tries, also when they're all sent at once", async () => {
    const r = await sendCode({ email: "a@b.test", known: false, network: null });
    if (!r.ok) throw new Error(r.error);
    const wrong = { id: r.id, email: "a@b.test", code: wrongOf(r.shown!) };
    const tries = await Promise.all(Array.from({ length: 12 }, () => checkCode(wrong)));
    expect(tries.every((t) => !t.ok)).toBe(true);
    expect((await allCompaniesDb.loginCode.findUniqueOrThrow({ where: { id: r.id } })).tries).toBe(5);
    expect(await checkCode({ ...wrong, code: r.shown! })).toEqual({ ok: false, error: "code_expired" });
  });

  it("typed twice at the same moment lets only one in", async () => {
    const r = await sendCode({ email: "a@b.test", known: false, network: null });
    if (!r.ok) throw new Error(r.error);
    const both = await Promise.all([1, 2].map(() => checkCode({ id: r.id, email: "a@b.test", code: r.shown! })));
    expect(both.filter((x) => x.ok)).toHaveLength(1);
  });

  it("stops working after 10 minutes", async () => {
    const now = new Date();
    const send = async () => { const r = await sendCode({ email: "a@b.test", known: false, network: null }, now); if (!r.ok) throw new Error(r.error); return { id: r.id, email: "a@b.test", code: r.shown! }; };
    expect(await checkCode(await send(), new Date(+now + 10 * 60_000))).toEqual({ ok: false, error: "code_expired" });
    expect(await checkCode(await send(), new Date(+now + 10 * 60_000 - 1000))).toEqual({ ok: true });
  });

  it("a newer one ends it, after a minute's wait; another browser's request doesn't", async () => {
    const p = await regular();
    await ask(p.email);
    const old = (await readCodeTrip())!;
    expect(await result(sendAnotherCode())).toEqual({ error: "too_soon" });
    await sendCode({ email: p.email, known: false, network: null }); // someone else asks for the same email
    await writeCodeTrip({ ...old, sentAt: old.sentAt - 61_000 });
    expect(await result(sendAnotherCode())).toEqual({ error: undefined });
    expect(await checkCode({ id: old.id, email: p.email, code: old.shown! })).toEqual({ ok: false, error: "code_expired" });
    expect(await type(await shown())).toBe("/chat");
  });

  it("someone else asking doesn't cancel the one you're typing", async () => {
    const p = await regular();
    await ask(p.email);
    for (let i = 0; i < 3; i++) await sendCode({ email: p.email, known: false, network: null });
    expect(await type(await shown())).toBe("/chat");
  });

  it("is never saved in a readable form, and neither is the email", async () => {
    const p = await regular();
    await ask(p.email);
    const saved = JSON.stringify([await allCompaniesDb.loginCode.findMany(), await allCompaniesDb.email.findMany({ where: { body: { contains: "sign in to the IT help desk is" } } })]);
    expect(saved).not.toContain(await shown());
    expect(saved).not.toContain(p.email);
    expect(saved).not.toContain(network);
    expect(jar.get("helpdesk_code")).not.toContain(await shown());
  });

  it("belongs to no company, so no company can read them", async () => {
    await expect(async () => acme.loginCode.findMany()).rejects.toThrow(/aren't part of a company/);
    await expect(async () => acme.loginCode.deleteMany()).rejects.toThrow(/aren't part of a company/);
  });
});

describe("limits", () => {
  const many = async (n: number, o: { email?: string; known?: boolean; network?: string | null }, now = new Date()) => {
    const got = [];
    for (let i = 0; i < n; i++) got.push((await sendCode({ email: o.email ?? fresh(), known: o.known ?? false, network: o.network ?? null }, now)).ok);
    return got.filter(Boolean).length;
  };

  it("5 codes in 15 minutes and 30 a day for one email, and refused ones aren't sent", async () => {
    const start = new Date();
    expect(await many(8, { email: "a@b.test" }, start)).toBe(5);
    let day = 5;
    for (let i = 1; i < 12; i++) day += await many(6, { email: "a@b.test" }, new Date(+start + i * 16 * 60_000));
    expect(day).toBe(30);
    expect(await many(1, { email: "a@b.test" }, new Date(+start + 27 * 60 * 60_000))).toBe(1);
  });

  it("a stranger using up someone's codes doesn't lock them out of a browser they've used", async () => {
    const p = await regular();
    expect(await signIn(p.email)).toBe("/chat");
    jar.delete("helpdesk_session");
    await many(9, { email: p.email });
    expect(await signIn(p.email)).toBe("/chat");
    jar.clear();
    expect(await ask(p.email)).toEqual({ error: "too_many_codes" });
  });

  it("one address on the network, and everyone together", async () => {
    vi.stubEnv("CODES_PER_NETWORK_PER_HOUR", "4"); vi.stubEnv("CODES_PER_HOUR", "6");
    expect(await many(6, { network: "9.9.9.9" })).toBe(4);
    expect(await many(6, {})).toBe(2);
    expect(await many(1, { known: true, network: "9.9.9.9" })).toBe(1);
  });

  it("reads the address our own host added, not one the sender made up", () => {
    expect(networkOf(new Headers({ "x-forwarded-for": "6.6.6.6, 10.1.1.1" }))).toBe("10.1.1.1");
    expect(networkOf(new Headers())).toBeNull();
  });
});

describe("in a live app", () => {
  it("without a mail service nobody gets a code, and it's never shown on the page", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await ask("meera.iyer@acme.test")).toEqual({ error: "no_mail" });
    await writeCodeTrip({ id: "x", email: "a@b.test", intent: { kind: "login" }, sentAt: 0, shown: "123456" });
    expect((await readCodeTrip())!.shown).toBeUndefined();
  });

  it("a really sent code is only in the email", async () => {
    const mails: { to: string; subject: string; text: string }[] = [];
    const r = await sendCode({ email: "a@b.test", known: false, network: null }, new Date(), async (m) => { mails.push(m); return "SENT"; });
    expect(r).toEqual({ ok: true, id: expect.any(String) });
    const code = /is: (\d{6})/.exec(mails[0].text)![1];
    expect(mails[0]).toMatchObject({ to: "a@b.test", subject: "Your sign-in code" });
    expect(await checkCode({ id: (r as { id: string }).id, email: "a@b.test", code })).toEqual({ ok: true });
  });

  it("a mail service that fails is said plainly, and its code can't be used or logged", async () => {
    let text = "";
    const r = await sendCode({ email: "a@b.test", known: false, network: null }, new Date(), async (m) => { text = m.text; throw new Error(m.text); });
    expect(r).toEqual({ ok: false, error: "mail_failed" });
    const code = /is: (\d{6})/.exec(text)![1];
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(code);
    const { id } = await allCompaniesDb.loginCode.findFirstOrThrow();
    expect(await checkCode({ id, email: "a@b.test", code })).toEqual({ ok: false, error: "code_expired" });
  });
});

describe("staying in and getting out", () => {
  it("a leaver can't sign in, and a code asked for before they left doesn't help", async () => {
    const p = await regular();
    await ask(p.email);
    const code = await shown();
    expect((await applyLeave(meera, { employeeId: p.id })).ok).toBe(true);
    expect(await type(code)).toBe("/login/company");
    expect(await result(chooseCompany(form({ employeeId: p.id })))).toBe("/login?error=not_on_list");
    expect(await me()).toBeNull();
  });

  it("signing someone out everywhere ends their session; a new code brings them back", async () => {
    const p = await regular();
    await signIn(p.email);
    expect((await resetSignIn(meera, p.id)).message).toContain(p.email);
    expect(await me()).toBeNull();
    jar.clear();
    expect(await signIn(p.email)).toBe("/login/company");
  });

  it("a changed email ends the session, the old one stops working, and the old address is told", async () => {
    const p = await regular();
    await signIn(p.email);
    const next = fresh();
    expect((await editPerson(meera, { employeeId: p.id, name: "Test Person", email: next, employeeNumber: null })).ok).toBe(true);
    expect(await me()).toBeNull();
    const sent: { to: string; text: string }[] = [];
    await deliverEmails(meera.org, new Date(), async (m) => { sent.push(m); return "SENT"; });
    const told = sent.filter((m) => m.text.includes("no longer signs you in"));
    expect(told.map((m) => m.to)).toEqual([p.email]);
    expect(told[0].text).not.toContain(next);
    jar.clear();
    expect(await signIn(p.email)).toBe("/login/company");
    expect(await result(chooseCompany(form({ employeeId: p.id })))).toBe("/login?error=not_on_list");
    jar.clear();
    expect(await signIn(next)).toBe("/login/company");
    expect(await result(chooseCompany(form({ employeeId: p.id })))).toBe("/chat");
  });

  it("'keep me signed in' lasts 14 days, but admins sign in every working day, also a new admin", async () => {
    const [p, admin, plain] = [await regular(), await regular({ orgAdmin: true }), await regular()];
    const start = Date.now(), HOUR = 3_600_000;
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const later = async (cookies: Map<string, string>, ms: number) => { vi.setSystemTime(start + ms); jar.clear(); cookies.forEach((v, k) => jar.set(k, v)); const u = await me(); vi.setSystemTime(start); return !!u; };
    const cookiesOf = async (email: string, more = {}) => { jar.clear(); expect(await signIn(email, "login", more)).toBe("/chat"); return new Map(jar); };
    const [stays, boss, short] = [await cookiesOf(p.email, { stay: "on" }), await cookiesOf(admin.email, { stay: "on" }), await cookiesOf(plain.email)];
    expect([await later(stays, 13 * 24 * HOUR), await later(stays, 15 * 24 * HOUR)]).toEqual([true, false]);
    expect([await later(short, 7 * HOUR), await later(short, 9 * HOUR)]).toEqual([true, false]);
    expect([await later(boss, 7 * HOUR), await later(boss, 9 * HOUR)]).toEqual([true, false]);
    await acme.employee.update({ where: { id: p.id }, data: { role: "IT_ADMIN" } });
    expect(await later(stays, 9 * HOUR)).toBe(false);
  });
});

describe("a new company with only an email", () => {
  const details = { company: "Coforge Test", name: "Asha Rao", title: "Head of IT", office: "Noida" };
  const start = () => result(startCompany({ errors: {} }, form({ ...details, anyway: "on" })));

  it("email, code, company name, in", async () => {
    const email = fresh();
    expect(await signIn(email, "signup")).toBe("/signup/company");
    expect(await start()).toBe("/home");
    expect(await me()).toMatchObject({ email, orgAdmin: true, role: "IT_ADMIN", org: { name: "Coforge Test" } });
    jar.clear();
    expect(await signIn(email)).toBe("/chat");
  });

  it("someone already on a company's list is shown it first", async () => {
    const p = await person();
    expect(await signIn(p.email, "signup")).toBe("/login/company");
  });

  it("can't be made without a code, when sign-up is closed, or more than 3 times", async () => {
    expect(await start()).toMatch(/^\/signup\?error/);
    const email = fresh();
    for (let i = 0; i < 3; i++) { await allCompaniesDb.loginCode.deleteMany(); await signIn(email, "signup"); expect(await start()).toBe("/home"); jar.clear(); }
    await signIn(email, "signup");
    expect(await start()).toMatchObject({ message: expect.stringMatching(/3 companies/) });
    vi.stubEnv("COMPANY_SIGNUP", "off");
    expect(await ask(fresh(), "signup")).toEqual({ error: "signup_closed" });
    expect(await start()).toBe("/signup?error=signup_closed");
  });
});
