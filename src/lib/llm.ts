// The only file that talks to the LLM provider. Today: OpenRouter, model DeepSeek Flash,
// through the OpenAI-compatible Chat Completions API. Changing provider = changing .env.

import OpenAI from "openai";
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";

let client: OpenAI | null = null;

function getClient() {
  if (client) return client;
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) throw new Error("LLM_API_KEY is not set in .env.");
  client = new OpenAI({
    apiKey,
    baseURL: process.env.LLM_BASE_URL || "https://openrouter.ai/api/v1",
    // One slow call shouldn't keep someone waiting for minutes: 30 s, then one retry.
    timeout: 30_000,
    maxRetries: 1,
    // OpenRouter shows these on its dashboard so usage is easy to find.
    defaultHeaders: { "X-Title": "IT Helpdesk Agent" },
  });
  return client;
}

export function modelName() {
  const model = process.env.LLM_MODEL;
  if (!model) throw new Error("LLM_MODEL is not set in .env.");
  return model;
}

export type LlmUsage = { promptTokens: number; completionTokens: number; /** null: the provider didn't say. */ costUsd: number | null };

/** Why a model call failed, in terms the app can act on. Never carries the key or the request. */
export type LlmFailure = "timeout" | "unreachable" | "busy" | "credits" | "config" | "down";

export class LlmError extends Error {
  constructor(readonly kind: LlmFailure, readonly status?: number) {
    super(`LLM call failed: ${kind}${status ? ` (${status})` : ""}`);
    this.name = "LlmError";
  }
}

/** Sorts an SDK error into one of the kinds above. */
export function classify(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new LlmError("timeout");
  if (err instanceof OpenAI.APIConnectionError) return new LlmError("unreachable");
  if (err instanceof OpenAI.APIError) {
    const s = err.status;
    if (s === 429) return new LlmError("busy", s);
    if (s === 402) return new LlmError("credits", s);
    if (s === 401 || s === 403 || s === 404) return new LlmError("config", s);
    return new LlmError("down", s);
  }
  if (err instanceof Error && /is not set in \.env/.test(err.message)) return new LlmError("config");
  return new LlmError("down");
}

/** What to tell the person. Config and credit problems are ours, not theirs, so say so plainly. */
export function failureMessage(kind: LlmFailure) {
  switch (kind) {
    case "timeout":
      return "The AI service took too long to answer. Please try again.";
    case "busy":
      return "The AI service is busy right now. Please wait a minute and try again.";
    case "credits":
    case "config":
      return "The assistant isn't available because of a setup problem on our side. Please contact the IT desk for now.";
    default:
      return "The AI service isn't reachable right now. Please try again in a few minutes.";
  }
}

/** One model call. Returns the response and its token usage and cost (OpenRouter reports cost). */
export async function complete(
  params: Omit<ChatCompletionCreateParamsNonStreaming, "model">,
  model?: string,
): Promise<{ response: ChatCompletion; usage: LlmUsage }> {
  let response: ChatCompletion;
  try {
    response = await getClient().chat.completions.create({
      model: model ?? modelName(),
      ...params,
      // OpenRouter extension: include the cost of this call in `usage`.
      ...({ usage: { include: true } } as object),
    });
  } catch (err) {
    throw classify(err);
  }
  const u = response.usage as (ChatCompletion["usage"] & { cost?: number }) | undefined;
  return {
    response,
    usage: { promptTokens: u?.prompt_tokens ?? 0, completionTokens: u?.completion_tokens ?? 0, costUsd: u?.cost ?? null },
  };
}

/** The embedding model (turns text into vectors for document search). Override with EMBEDDING_MODEL in .env. */
export function embeddingModelName() {
  return process.env.EMBEDDING_MODEL || "openai/text-embedding-3-small";
}

/** Embeds texts in one call. Returns one vector per text, in order, and the cost. */
export async function embed(texts: string[]): Promise<{ vectors: number[][]; promptTokens: number; costUsd: number | null }> {
  const response = await getClient().embeddings.create({ model: embeddingModelName(), input: texts });
  const vectors = [...response.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  const u = response.usage as { prompt_tokens?: number; cost?: number } | undefined;
  return { vectors, promptTokens: u?.prompt_tokens ?? 0, costUsd: u?.cost ?? null };
}
