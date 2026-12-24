// pnpm docs:ingest — reads docs/kb/*.md, splits them into sections, embeds them and replaces the stored copy.
import { config } from "dotenv";
config({ path: ".env", quiet: true });
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

async function main() {
  const { db } = await import("@/lib/db");
  const { embed, embeddingModelName } = await import("@/lib/llm");
  const { parseDoc, embeddingText } = await import("@/lib/docs/parse");
  const { toBytes } = await import("@/lib/docs/search");

  const dir = path.join(process.cwd(), "docs", "kb");
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const docs = files.map((f) => parseDoc(f.replace(/\.md$/, ""), readFileSync(path.join(dir, f), "utf8")));
  const rows = docs.flatMap((d) => d.sections.map((s) => ({ doc: d, s })));

  const model = embeddingModelName();
  const { vectors, costUsd } = await embed(rows.map(({ doc, s }) => embeddingText(doc, s)));

  await db.$transaction([
    db.docChunk.deleteMany(),
    ...rows.map(({ doc, s }, i) =>
      db.docChunk.create({
        data: {
          docSlug: doc.slug,
          docTitle: doc.title,
          section: s.section,
          content: s.content,
          roles: doc.roles === "all" ? "all" : doc.roles.join(","),
          embedding: toBytes(vectors[i]),
          model,
        },
      }),
    ),
  ]);
  console.log(`Imported ${docs.length} documents as ${rows.length} sections with ${model}. Cost: $${costUsd.toFixed(6)}`);
  for (const d of docs) console.log(`  ${d.slug.padEnd(22)} ${String(d.sections.length).padStart(2)} sections  readers: ${d.roles === "all" ? "everyone" : d.roles.join(", ")}`);
  await db.$disconnect();
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
