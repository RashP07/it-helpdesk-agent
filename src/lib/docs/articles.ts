// Help articles written inside the app. Saving one cuts it into sections, turns them into vectors for the
// search, and replaces the article's old sections, all together. If the AI service can't be reached
// nothing is saved, so the agent never answers from half an article.

import type { CurrentUser } from "@/lib/auth/load-user";
import { saveAiUse } from "@/lib/ai-use";
import { change, refuse, type Result } from "@/lib/change";
import { dbFor, type OrgTx } from "@/lib/db";
import { embed, embeddingModelName } from "@/lib/llm";
import { canOpenPage } from "@/lib/permissions";
import { label, lines } from "@/lib/text";
import { embeddingText, sectionsOf } from "./parse";
import { toBytes } from "./search";

export const MAX_BODY = 20_000;
const MAX_SECTIONS = 80;
const MAX_ARTICLES = 500;

/** Who may read it. The agent never uses an article for someone who may not. */
export const READERS = { all: "Everyone", "MANAGER,IT_ADMIN": "Managers and IT", IT_ADMIN: "IT only" } as const;
export type Readers = keyof typeof READERS;

/** `seen`: when the version being edited was saved, so two people can't undo each other's work. */
export type ArticleInput = { id: string | null; title: string; body: string; roles: Readers; seen: string | null };

const articlesAdmin = (actor: CurrentUser) => (canOpenPage(actor, "articles") ? null : "Only IT admins and company admins can change help articles.");
export type ArticleText = { slug: string; title: string; body: string; roles: string };

/** The rows the search reads for one article. Calls the embedding service, so run it outside a transaction. */
export async function chunksFor(orgId: string, a: ArticleText) {
  const sections = sectionsOf(a.body);
  const { vectors, ...use } = await embed(sections.map((s) => embeddingText(a, s)));
  const model = embeddingModelName();
  await saveAiUse(orgId, "ARTICLE", { model, ...use });
  return sections.map((s, i) => ({ docSlug: a.slug, docTitle: a.title, section: s.section, content: s.content, roles: a.roles, embedding: toBytes(vectors[i]), model }));
}

export async function replaceChunks(tx: OrgTx, slug: string, rows: Awaited<ReturnType<typeof chunksFor>>) {
  await tx.docChunk.deleteMany({ where: { docSlug: slug } });
  if (rows.length) await tx.docChunk.createMany({ data: rows });
}

export async function saveArticle(actor: CurrentUser, input: ArticleInput): Promise<Result & { id?: string }> {
  const db = dbFor(actor.org.id);
  const title = label(input.title, 120);
  const body = lines(input.body);
  const action = input.id ? "article_edit" : "article_add";
  const record = { id: input.id, title, roles: input.roles, letters: body.length };

  // Everything that can be checked first is, before paying for the vectors.
  const old = input.id ? await db.article.findUnique({ where: { id: input.id } }) : null;
  const problem =
    title.length < 3 ? "Enter a title of at least 3 letters."
    : body.length < 20 ? "Write at least a sentence or two."
    : body.length > MAX_BODY ? `The article is too long (${body.length.toLocaleString("en-IN")} letters of ${MAX_BODY.toLocaleString("en-IN")}). Split it into two.`
    : sectionsOf(body).length > MAX_SECTIONS ? "The article has too many headings. Split it into two."
    : input.id && !old ? "That article doesn't exist any more."
    : !input.id && (await db.article.count()) >= MAX_ARTICLES ? `There can be at most ${MAX_ARTICLES} articles.`
    : null;
  const notAllowed = articlesAdmin(actor) ?? problem;
  if (notAllowed) return change(actor, action, record, { notAllowed }, async () => "");

  // The address stays when the title changes, so its sections are always found again.
  const slug = old?.slug ?? `${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "article"}-${crypto.randomUUID().slice(0, 6)}`;
  let rows: Awaited<ReturnType<typeof chunksFor>>;
  try {
    rows = await chunksFor(actor.org.id, { slug, title, body, roles: input.roles });
  } catch (err) {
    console.error("[articles] embedding failed:", err instanceof Error ? err.message : err);
    return { ok: false, message: "The AI service couldn't be reached, so nothing was saved. Your text is still here: try again in a minute." };
  }
  let id = old?.id;
  const result = await change(actor, action, record, { notAllowed: null }, async (tx) => {
    const data = { title, body, roles: input.roles, updatedById: actor.id };
    if (old) {
      const now = (await tx.article.findUnique({ where: { id: old.id } })) ?? refuse("Someone deleted this article while you were writing.");
      if (input.seen !== now.updatedAt.toISOString()) refuse("Someone else changed this article while you were writing. Copy your text, reload the page, and add your changes again.");
      await tx.article.update({ where: { id: old.id }, data });
    } else id = (await tx.article.create({ data: { slug, ...data } })).id;
    await replaceChunks(tx, slug, rows);
    return `${old ? "Saved" : "Added"} “${title}” for ${READERS[input.roles].toLowerCase()}. The agent uses it from now on.`;
  });
  return result.ok ? { ...result, id } : result;
}

export const deleteArticle = (actor: CurrentUser, id: string): Promise<Result> =>
  change(actor, "article_delete", { id }, { notAllowed: articlesAdmin(actor) }, async (tx) => {
    const a = (await tx.article.findUnique({ where: { id } })) ?? refuse("That article doesn't exist any more.");
    await tx.docChunk.deleteMany({ where: { docSlug: a.slug } });
    await tx.article.deleteMany({ where: { id } });
    return { message: `Deleted “${a.title}”. The agent no longer uses it.`, record: { id, title: a.title, roles: a.roles } };
  });
