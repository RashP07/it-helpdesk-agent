"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/current-user";
import { TICKET_PRIORITIES, type TicketPriority } from "@/lib/domain";
import { setPriority, workTicket, type TicketResult } from "@/lib/tickets";

const Input = z.object({
  ticketId: z.string().min(1).max(64),
  action: z.enum(["START", "DONE", "NO", "HOLD", "RESUME"]),
  note: z.string().max(300).optional(),
});

/** Called by the buttons on the Tickets page. Who is acting comes from the session, never from the browser. */
export async function updateTicket(input: z.infer<typeof Input>): Promise<TicketResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session ended. Please sign in again." };
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That couldn't be read. Refresh and try again." };

  const result = await workTicket(user, parsed.data.ticketId, parsed.data.action, parsed.data.note);
  // The layout too: the menu shows how many tickets are waiting.
  revalidatePath("/tickets", "layout");
  revalidatePath("/requests");
  return result;
}

export async function changePriority(ticketId: string, priority: TicketPriority): Promise<TicketResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Your session ended. Please sign in again." };
  const parsed = z.object({ ticketId: z.string().min(1).max(64), priority: z.enum(TICKET_PRIORITIES) }).safeParse({ ticketId, priority });
  if (!parsed.success) return { ok: false, message: "That couldn't be read. Refresh and try again." };
  const result = await setPriority(user, parsed.data.ticketId, parsed.data.priority);
  revalidatePath("/tickets");
  revalidatePath("/requests");
  return result;
}
