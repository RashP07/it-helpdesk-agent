// pnpm docs:ingest — reads each company's help articles, splits them into sections, embeds them and replaces
// that company's stored copy. One company's articles are never searched by another.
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
  await allCompaniesDb.$disconnect();
}

async function ingest(orgId: string, folder: string) {
  const { dbFor } = await import("@/lib/db");
  const { embed, embeddingModelName } = await import("@/lib/llm");
  const { parseDoc, embeddingText } = await import("@/lib/docs/parse");
  const { toBytes } = await import("@/lib/docs/search");

  const dir = path.join(process.cwd(), "docs", folder);
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const docs = files.map((f) => parseDoc(f.replace(/\.md$/, ""), readFileSync(path.join(dir, f), "utf8")));
  const rows = docs.flatMap((d) => d.sections.map((s) => ({ doc: d, s })));

  const model = embeddingModelName();
  const { vectors, costUsd } = await embed(rows.map(({ doc, s }) => embeddingText(doc, s)));

  await dbFor(orgId).$transaction(async (tx) => {
    await tx.docChunk.deleteMany();
    await tx.docChunk.createMany({
      data: rows.map(({ doc, s }, i) => ({
          docSlug: doc.slug,
          docTitle: doc.title,
          section: s.section,
          content: s.content,
          roles: doc.roles === "all" ? "all" : doc.roles.join(","),
          embedding: toBytes(vectors[i]),
          model,
      })),
    });
  });
  console.log(`${orgId}: imported ${docs.length} documents as ${rows.length} sections with ${model}. Cost: $${costUsd.toFixed(6)}`);
  for (const d of docs) console.log(`  ${d.slug.padEnd(22)} ${String(d.sections.length).padStart(2)} sections  readers: ${d.roles === "all" ? "everyone" : d.roles.join(", ")}`);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
