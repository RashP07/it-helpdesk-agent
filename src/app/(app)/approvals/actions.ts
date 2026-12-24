"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { decide, type DecisionResult } from "@/lib/approvals";
import { decideTicket } from "@/lib/tickets";

const Input = z.object({
  kind: z.enum(["app", "ticket"]),
  id: z.string().min(1).max(64),
  decision: z.enum(["APPROVE", "DENY"]),
  note: z.string().max(300).optional(),
});

/** Called by the Approve / Deny buttons. Who is deciding comes from the session, never from the browser. */
export async function decideRequest(input: z.infer<typeof Input>): Promise<DecisionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session ended. Please sign in again." };
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That request couldn't be read. Refresh and try again." };

  const { kind, id, decision, note } = parsed.data;
  const result = kind === "ticket" ? await decideTicket(user, id, decision, note) : await decide(user, id, decision, note);
  revalidatePath("/approvals");
  revalidatePath("/requests");
  revalidatePath("/tickets");
  return result;
}
