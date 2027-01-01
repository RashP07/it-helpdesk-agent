// Finds the help-document sections closest in meaning to a question, among their own company's articles that their role may read.

import type { CurrentUser } from "@/lib/auth/load-user";
import { saveAiUse } from "@/lib/ai-use";
import { dbFor } from "@/lib/db";
import { embed, embeddingModelName } from "@/lib/llm";
import { canReadDoc } from "./parse";

export function toBytes(v: number[]) {
  return new Uint8Array(new Float32Array(v).buffer);
}

export function fromBytes(b: Uint8Array) {
  const copy = new Uint8Array(b); // aligned copy
  return new Float32Array(copy.buffer);
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Below this similarity a section isn't treated as an answer. */
export const MIN_SCORE = 0.4; // measured: related questions 0.47+, unrelated 0.36 or less

/** How the search tool words its result. Feedback and Analytics read these back from saved steps. */
export const FOUND = "Found in: ";
export const NOT_FOUND = "No help article matches this question.";
/** The tools whose saved steps name articles. */
export const READS_ARTICLES = ["search_docs", "start_fix"];
/** The articles named in a saved step, or none. */
export const titlesIn = (message: string) => (message.startsWith(FOUND) ? message.slice(FOUND.length).split("; ") : []);

export type DocHit = { slug: string; title: string; section: string; content: string; score: number };

export async function searchDocs(query: string, user: Pick<CurrentUser, "org" | "role">, limit = 3): Promise<DocHit[]> {
  // Filter by role BEFORE ranking: a section this role can't read is never a candidate.
  const chunks = (await dbFor(user.org.id).docChunk.findMany({ where: { model: embeddingModelName() } })).filter((c) =>
    canReadDoc(c.roles, user.role),
  );
  if (chunks.length === 0) return [];
  const { vectors, ...use } = await embed([query]);
  await saveAiUse(user.org.id, "SEARCH", { model: embeddingModelName(), ...use });
  const q = vectors[0];
  return chunks
    .map((c) => ({
      slug: c.docSlug,
      title: c.docTitle,
      section: c.section,
      content: c.content,
      score: cosine(q, fromBytes(c.embedding)),
    }))
    .filter((h) => h.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
