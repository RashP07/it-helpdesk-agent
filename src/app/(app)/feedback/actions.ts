"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import type { Result } from "@/lib/change";
import { giveFeedback, reviewFeedback, type Review, type Vote } from "@/lib/feedback";
import { MAX_COMMENT } from "@/lib/feedback-reasons";

const ENDED: Result = { ok: false, message: "Your session ended. Please sign in again." };
const UNREADABLE: Result = { ok: false, message: "That couldn't be read. Refresh and try again." };
const id = z.string().min(1).max(64);
const text = z.string().max(MAX_COMMENT * 2).optional(); // the exact limit is checked, and explained, in feedback.ts

const VoteInput = z.object({ about: z.enum(["ANSWER", "TICKET"]), id, vote: z.enum(["GOOD", "BAD"]).nullable(), reason: z.string().max(30).optional(), comment: text });

/** The thumbs in the chat and the buttons on My requests. Who is voting comes from the session. */
export async function sendFeedback(input: Vote): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return ENDED;
  const parsed = VoteInput.safeParse(input);
  if (!parsed.success) return UNREADABLE;
  const result = await giveFeedback(user, parsed.data);
  if (parsed.data.about === "TICKET") revalidatePath("/requests");
  revalidatePath("/feedback", "layout");
  return result;
}

const ReviewInput = z.object({ id, outcome: z.enum(["FIXED", "REOPENED", "NO_CHANGE"]), reply: text, seen: z.string().max(40) });

/** IT's buttons on the Feedback page. */
export async function finishReview(input: Review): Promise<Result> {
  const user = await getCurrentUser();
  if (!user) return ENDED;
  const parsed = ReviewInput.safeParse(input);
  if (!parsed.success) return UNREADABLE;
  const result = await reviewFeedback(user, parsed.data);
  revalidatePath("/feedback", "layout"); // the menu counts these, and open tickets
  revalidatePath("/tickets");
  return result;
}
