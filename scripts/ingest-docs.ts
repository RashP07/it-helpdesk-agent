// pnpm docs:ingest — reads the demo companies' help articles, splits them into sections, embeds them and replaces
// the stored copy. Articles written or edited inside the app are left alone. One company's articles are never searched by another.
import { config } from "dotenv";
config({ path: ".env", quiet: true });
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const COMPANIES = [
  { orgId: "acme", folder: "kb" },
  { orgId: "globex", folder: "kb-globex" },
];

async function main() {
  const { allCompaniesDb } = await import("@/lib/db");
  for (const c of COMPANIES) {
    if (await allCompaniesDb.organization.findUnique({ where: { id: c.orgId } })) await ingest(c.orgId, c.folder);
    else console.log(`No company "${c.orgId}" in this database, skipped. Run pnpm db:seed first.`);
  }
  await refreshOld();
  await allCompaniesDb.$disconnect();
}

async function ingest(orgId: string, folder: string) {
  const { dbFor } = await import("@/lib/db");
  const { embed, embeddingModelName } = await import("@/lib/llm");
  const { parseDoc, embeddingText } = await import("@/lib/docs/parse");
  const { toBytes } = await import("@/lib/docs/search");
  const db = dbFor(orgId);

  // An article someone has edited in the app is theirs now: the file doesn't overwrite it.
  const edited = new Set((await db.article.findMany({ where: { updatedById: { not: null } }, select: { slug: true } })).map((a) => a.slug));
  const dir = path.join(process.cwd(), "docs", folder);
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const docs = files
    .map((f) => { const raw = readFileSync(path.join(dir, f), "utf8"); return { ...parseDoc(f.replace(/\.md$/, ""), raw), body: raw.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").trim() }; })
    .filter((d) => !edited.has(d.slug));
  const rows = docs.flatMap((d) => d.sections.map((s) => ({ doc: d, s })));
  const rolesOf = (d: (typeof docs)[number]) => (d.roles === "all" ? "all" : d.roles.join(","));

  const model = embeddingModelName();
  const { vectors, costUsd } = rows.length ? await embed(rows.map(({ doc, s }) => embeddingText(doc, s))) : { vectors: [], costUsd: 0 };

  await db.$transaction(async (tx) => {
    await tx.docChunk.deleteMany({ where: { docSlug: { notIn: [...edited] } } });
    await tx.article.deleteMany({ where: { updatedById: null } });
    await tx.article.createMany({ data: docs.map((d) => ({ slug: d.slug, title: d.title, body: d.body, roles: rolesOf(d) })) });
    await tx.docChunk.createMany({
      data: rows.map(({ doc, s }, i) => ({ docSlug: doc.slug, docTitle: doc.title, section: s.section, content: s.content, roles: rolesOf(doc), embedding: toBytes(vectors[i]), model })),
    });
  });
  console.log(`${orgId}: imported ${docs.length} documents as ${rows.length} sections with ${model}. Cost: $${(costUsd ?? 0).toFixed(6)}${edited.size ? ` Kept ${edited.size} edited in the app.` : ""}`);
  for (const d of docs) console.log(`  ${d.slug.padEnd(22)} ${String(d.sections.length).padStart(2)} sections  readers: ${d.roles === "all" ? "everyone" : d.roles.join(", ")}`);
}

/** After changing EMBEDDING_MODEL, articles written in the app need new vectors too, in every company. */
async function refreshOld() {
  const { allCompaniesDb, dbFor } = await import("@/lib/db");
  const { embeddingModelName } = await import("@/lib/llm");
  const { chunksFor, replaceChunks } = await import("@/lib/docs/articles");
  for (const a of await allCompaniesDb.article.findMany({ where: { updatedById: { not: null } } })) {
    const db = dbFor(a.orgId);
    if (await db.docChunk.count({ where: { docSlug: a.slug, model: embeddingModelName() } })) continue;
    const rows = await chunksFor(a.orgId, a);
    await db.$transaction((tx) => replaceChunks(tx, a.slug, rows));
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
