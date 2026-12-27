import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fake embeddings, as in docs.test.ts. No network.
const state = vi.hoisted(() => ({ down: false, calls: 0 }));
const VOCAB = ["wifi", "vpn", "password", "badge", "secret", "printer"];
vi.mock("@/lib/llm", async (original) => ({
  ...(await original<object>()),
  embeddingModelName: () => "fake-embed",
  embed: async (texts: string[]) => {
    if (state.down) throw new Error("no network");
    state.calls++;
    return { vectors: texts.map((t) => VOCAB.map((w) => t.toLowerCase().split(/\W+/).filter((x) => x === w).length)), costUsd: 0 };
  },
}));

import { colleagueIsHere, createCompany } from "@/lib/auth/accounts";
import { loadUser, type CurrentUser } from "@/lib/auth/load-user";
import { dbFor } from "@/lib/db";
import { deleteArticle, saveArticle, type ArticleInput } from "@/lib/docs/articles";
import { sectionsOf } from "@/lib/docs/parse";
import { searchDocs } from "@/lib/docs/search";
import { companyOverview, skipStep } from "@/lib/setup";

let boss: CurrentUser;
let db: ReturnType<typeof dbFor>;
const load = async (id: string) => (await loadUser({ id }))!;
const account = (email: string, issuer = "email") => ({ issuer, subject: email, email, emailVerified: true, name: "" });
async function company(email: string) {
  vi.stubEnv("NODE_ENV", "development");
  const made = await createCompany(account(email), { company: "New Co", name: "Boss One", title: "IT Head", office: "Pune" });
  vi.unstubAllEnvs();
  if ("error" in made) throw new Error(made.error);
  return load(made.session.employeeId!);
}
beforeEach(async () => { state.down = false; boss = await company(`${randomUUID()}@new.test`); db = dbFor(boss.org.id); });

const person = async (over: object = {}) => load((await db.employee.create({ data: { email: `${randomUUID()}@new.test`, name: "Pat Low", title: "X", role: "EMPLOYEE", departmentId: "ENG", location: "MAIN", ...over } })).id);
const text = (over: Partial<ArticleInput> = {}): ArticleInput => ({ id: null, title: "Office wifi", body: "Join the wifi called Office with your work email.", roles: "all", seen: null, ...over });

describe("help articles inside the app", () => {
  it("a new article is found at once, only in its own company", async () => {
    const p = await person();
    expect(await searchDocs("wifi", p)).toEqual([]);
    expect((await saveArticle(boss, text())).ok).toBe(true);
    expect((await searchDocs("wifi", p)).map((h) => h.title)).toEqual(["Office wifi"]);
    const other = await company(`${randomUUID()}@else.test`);
    expect(await searchDocs("wifi", other)).toEqual([]);
    expect(await db.auditLog.findFirst({ where: { action: "article_add" } })).toMatchObject({ outcome: "SUCCESS", actorId: boss.id });
  });
  it("an IT-only article never reaches an employee, also after its readers change", async () => {
    const p = await person();
    const { id } = await saveArticle(boss, text({ title: "Admin secret", body: "The secret steps for a password reset by IT." }));
    expect(await searchDocs("secret", p)).toHaveLength(1);
    const seen = (await db.article.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();
    expect((await saveArticle(boss, text({ id: id!, title: "Admin secret", body: "The secret steps for a password reset by IT.", roles: "IT_ADMIN", seen }))).ok).toBe(true);
    expect(await searchDocs("secret", p)).toEqual([]);
    expect(await searchDocs("secret", boss)).toHaveLength(1);
  });
  it("editing replaces the old text, and deleting removes it", async () => {
    const { id } = await saveArticle(boss, text());
    const seen = (await db.article.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();
    expect((await saveArticle(boss, text({ id: id!, title: "VPN", body: "Open the vpn app and sign in twice.", seen }))).ok).toBe(true);
    expect(await searchDocs("wifi", boss)).toEqual([]);
    expect(await searchDocs("vpn", boss)).toHaveLength(1);
    // An editor who still has the old version open can't undo that.
    expect((await saveArticle(boss, text({ id: id!, seen }))).message).toMatch(/Someone else changed/);
    expect((await deleteArticle(boss, id!)).ok).toBe(true);
    expect([await db.article.count(), await db.docChunk.count()]).toEqual([0, 0]);
  });
  it("saves nothing when the AI service is down, and doesn't pay for text that's refused", async () => {
    state.down = true;
    expect((await saveArticle(boss, text())).message).toMatch(/nothing was saved/);
    expect(await db.article.count()).toBe(0);
    state.down = false; state.calls = 0;
    expect((await saveArticle(boss, text({ title: "x" }))).message).toMatch(/title/);
    expect((await saveArticle(boss, text({ body: "a ".repeat(15_000) }))).message).toMatch(/too long/);
    expect((await saveArticle(boss, text({ body: "## h\nx\n".repeat(100) }))).message).toMatch(/too many headings/);
    expect((await saveArticle(await person({ role: "MANAGER" }), text())).message).toMatch(/Only IT admins/);
    expect(state.calls).toBe(0);
  });
  it("takes out hidden characters and cuts long sections between paragraphs", async () => {
    await saveArticle(boss, text({ body: "Join the wifi.\u200B\u{E0041}\u{E0042} Then sign in with your email." }));
    expect((await db.docChunk.findFirstOrThrow()).content).toBe("Join the wifi. Then sign in with your email.");
    const long = sectionsOf(`Intro\n\n## Steps\n${Array.from({ length: 12 }, (_, i) => `Step ${i} ${"word ".repeat(60)}`).join("\n\n")}\n\n${"x".repeat(4000)}`);
    expect(long.every((s) => s.content.length <= 1500)).toBe(true);
    expect(long.map((s) => s.content).join("\n")).toContain("Step 11");
    expect(long.filter((s) => s.section === "Steps").map((s) => s.content).join("").match(/x/g)!.length).toBe(4000);
  });
});

describe("the Home page", () => {
  const steps = async (u = boss) => Object.fromEntries((await companyOverview(u)).steps.map((s) => [s.id, s.done ? "done" : s.skipped ? "skipped" : "to do"]));
  it("a new company has everything to do; steps tick by themselves", async () => {
    expect(new Set(Object.values(await steps()))).toEqual(new Set(["to do"]));
    const p = await person({ role: "MANAGER" });
    await saveArticle(boss, text());
    await db.device.create({ data: { serial: "A", model: "B", type: "LAPTOP" } });
    await db.companySetup.create({ data: { backupApproverId: p.id } });
    expect(await steps()).toMatchObject({ people: "done", devices: "done", articles: "done", backup: "done", apps: "to do", admin: "to do", invite: "to do" });
    expect((await companyOverview(boss)).counts).toMatchObject({ people: 2, connected: 1, devices: 1, free: 1, articles: 1 });
    await person({ active: false });
    expect((await companyOverview(boss)).counts.people).toBe(2);
  });
  it("skip and undo; the backup approver stays; employees can't", async () => {
    const p = await person({ role: "MANAGER" });
    await db.companySetup.create({ data: { backupApproverId: p.id } });
    expect((await skipStep(boss, { step: "devices", skip: true })).ok).toBe(true);
    expect((await skipStep(boss, { step: "admin", skip: true })).ok).toBe(true);
    expect(await steps()).toMatchObject({ devices: "skipped", admin: "skipped", backup: "done" });
    await skipStep(boss, { step: "devices", skip: false });
    expect(await steps()).toMatchObject({ devices: "to do", admin: "skipped" });
    expect((await skipStep(p, { step: "devices", skip: true })).ok).toBe(false);
    const it = await person({ role: "IT_ADMIN", departmentId: "IT" });
    expect(await skipStep(it, { step: "admin", skip: false })).toMatchObject({ ok: false, message: "Only a company admin can decide this one." });
  });
});

describe("a colleague already made the company", () => {
  it("says yes only for the same work domain or Microsoft organisation, never for public mail", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const domain = `${randomUUID().slice(0, 8)}.test`;
    expect(await colleagueIsHere(account(`b@${domain}`))).toBe(false);
    await company(`a@${domain}`);
    vi.stubEnv("NODE_ENV", "development");
    expect(await colleagueIsHere(account(`b@${domain}`))).toBe(true);
    expect(await colleagueIsHere(account(`b@sub.${domain}`))).toBe(false);
    expect(await colleagueIsHere({ ...account(`b@${domain}`), emailVerified: false })).toBe(false);
    // However each of them proved the email: it's the same company.
    expect(await colleagueIsHere(account(`b@${domain}`, "https://accounts.google.com"))).toBe(true);
    const tenant = (id: string) => `https://login.microsoftonline.com/${id}/v2.0`;
    const mine = randomUUID();
    await db.account.create({ data: { employeeId: (await person()).id, issuer: tenant(mine), subject: "1", email: "x@y.test" } });
    await db.account.create({ data: { employeeId: (await person()).id, issuer: tenant("9188040d-6c67-4c5b-b112-36a304b66dad"), subject: "2", email: "x@outlook.com" } });
    expect(await colleagueIsHere({ ...account("z@other.test", tenant(mine)), emailVerified: false })).toBe(true);
    expect(await colleagueIsHere(account("z@outlook.com", tenant("9188040d-6c67-4c5b-b112-36a304b66dad")))).toBe(false);
    await db.account.create({ data: { employeeId: (await person()).id, issuer: "https://accounts.google.com", subject: "3", email: "x@gmail.com" } });
    expect(await colleagueIsHere(account("z@gmail.com", "https://accounts.google.com"))).toBe(false);
    vi.unstubAllEnvs();
  });
});
