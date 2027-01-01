// Picks the model for each call (Stage 12): the cheap model for simple questions, a stronger one
// for complex requests. Plain rules, no extra model call to decide.
//
// The stronger model is optional: set LLM_MODEL_STRONG in .env to turn routing on. Without it,
// every call uses LLM_MODEL, exactly as before.

import { modelName } from "@/lib/llm";
import type { ChatMessage, ToolStep } from "./agent";

export type Tier = "simple" | "complex";

const lastAsked = (history: ChatMessage[]) => [...history].reverse().find((m) => m.role === "user")?.content ?? "";
/** The message asks for more than one thing. */
export function asksSeveral(history: ChatMessage[]) {
  const last = lastAsked(history);
  return (last.match(/\?/g) ?? []).length >= 2 || /\b(and also|as well as|another thing|two things|also need)\b/i.test(last);
}

/** Why a turn counts as complex, or null when it's simple. Exported for tests and eval reports. */
export function complexReason(history: ChatMessage[], steps: ToolStep[] = []): string | null {
  if (lastAsked(history).length > 400) return "long message";
  if (asksSeveral(history)) return "several requests";
  if (history.filter((m) => m.role === "user").length >= 6) return "long conversation";
  // Mid-turn: the cheap model is struggling.
  if (steps.some((s) => s.result.outcome === "ERROR")) return "a tool call failed";
  if (steps.length >= 3) return "many steps";
  return null;
}

export function strongModelName() {
  return process.env.LLM_MODEL_STRONG || null;
}

/** The model to use for the next call. */
export function pickModel(history: ChatMessage[], steps: ToolStep[] = []): { model: string; tier: Tier; reason: string | null } {
  const reason = complexReason(history, steps);
  const strong = strongModelName();
  if (reason && strong) return { model: strong, tier: "complex", reason };
  return { model: modelName(), tier: "simple", reason };
}
