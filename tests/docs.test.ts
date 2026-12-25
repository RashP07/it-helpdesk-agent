import { beforeAll, describe, expect, it, vi } from "vitest";

// Fake embeddings: a word-count vector over a tiny vocabulary, so similar words score high. No network.
const VOCAB = ["vpn", "hotel", "password", "mfa", "reset", "runbook", "laptop", "warranty", "cricket"];
function fakeVector(text: string) {
  const words = text.toLowerCase().split(/\W+/);
  return VOCAB.map((w) => words.filter((x) => x === w).length);
}
vi.mock("@/lib/llm", () => ({
  embeddingModelName: () => "fake-embed",
  embed: async (texts: string[]) => ({ vectors: texts.map(fakeVector), costUsd: 0 }),
}));

import { ACME, db } from "./acme";
import type { Role } from "@/lib/domain";
import { parseDoc } from "@/lib/docs/parse";
import { cosine, fromBytes, searchDocs, toBytes } from "@/lib/docs/search";

describe("help documents", () => {
  it("splits a document into sections and reads its readers", () => {
    const doc = parseDoc(
      "x",
      "---\ntitle: VPN guide\nroles: MANAGER, IT_ADMIN\n---\nIntro text.\n## Install\nStep one.\n## Fix\nStep two.\n",
    );
    expect(doc.title).toBe("VPN guide");
    expect(doc.roles).toEqual(["MANAGER", "IT_ADMIN"]);
    expect(doc.sections.map((s) => s.section)).toEqual(["Overview", "Install", "Fix"]);
  });

  it("rejects a document with an unknown role or no roles", () => {
    expect(() => parseDoc("x", "---\ntitle: T\nroles: CEO\n---\n## A\nb")).toThrow(/unknown role/);
    expect(() => parseDoc("x", "---\ntitle: T\n---\n## A\nb")).toThrow(/needs roles/);
  });

  it("stores vectors without changing them", () => {
    const v = [0.25, -1.5, 3];
    expect(Array.from(fromBytes(toBytes(v)))).toEqual(v);
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
  });
});

const as = (role: Role) => ({ org: { id: ACME, name: "Acme Corp" }, role });

describe("search_docs respects who may read what", () => {
  beforeAll(async () => {
    await db.docChunk.deleteMany();
    const rows = [
      { docSlug: "vpn", docTitle: "VPN problems", section: "Hotel", content: "vpn hotel", roles: "all" },
      { docSlug: "mfa", docTitle: "MFA", section: "Lost phone", content: "mfa reset", roles: "all" },
      { docSlug: "runbook", docTitle: "IT runbook - MFA reset", section: "Steps", content: "mfa reset runbook runbook", roles: "IT_ADMIN" },
    ];
    for (const r of rows) {
      await db.docChunk.create({ data: { ...r, model: "fake-embed", embedding: toBytes(fakeVector(r.content)) } });
    }
  });

  it("finds the closest section", async () => {
    const hits = await searchDocs("my vpn drops at the hotel", as("EMPLOYEE"));
    expect(hits[0].title).toBe("VPN problems");
  });

  it("an employee never gets an IT-only runbook, even when it matches best", async () => {
    const hits = await searchDocs("mfa reset runbook", as("EMPLOYEE"));
    expect(hits.map((h) => h.title)).not.toContain("IT runbook - MFA reset");
    expect(hits[0].title).toBe("MFA");
  });

  it("an IT admin does get the runbook", async () => {
    const hits = await searchDocs("mfa reset runbook", as("IT_ADMIN"));
    expect(hits[0].title).toBe("IT runbook - MFA reset");
  });

  it("returns nothing for unrelated questions", async () => {
    expect(await searchDocs("who won the cricket match", as("EMPLOYEE"))).toEqual([]);
  });

  it("ignores sections embedded with a different model", async () => {
    await db.docChunk.updateMany({ data: { model: "old-model" } });
    expect(await searchDocs("vpn hotel", as("EMPLOYEE"))).toEqual([]);
    await db.docChunk.updateMany({ data: { model: "fake-embed" } });
  });
});
