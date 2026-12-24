// Finds the help-document sections closest in meaning to a question, among those this role may read.

import { db } from "@/lib/db";
import { embed, embeddingModelName } from "@/lib/llm";
import type { Role } from "@/lib/domain";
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

export type DocHit = { slug: string; title: string; section: string; content: string; score: number };

export async function searchDocs(query: string, role: Role, limit = 3): Promise<DocHit[]> {
  // Filter by role BEFORE ranking: a section this role can't read is never a candidate.
  const chunks = (await db.docChunk.findMany({ where: { model: embeddingModelName() } })).filter((c) =>
    canReadDoc(c.roles, role),
  );
  if (chunks.length === 0) return [];
  const { vectors } = await embed([query]);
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
