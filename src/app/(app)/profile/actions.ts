"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/auth/current-user";
import type { Result } from "@/lib/change";
import { reportWrong } from "@/lib/my-profile";

const Report = z.object({ about: z.enum(["DETAILS", "DEVICE", "APPS"]), text: z.string().max(5000) });

/** Always for the signed-in person. */
export async function sendReport(input: z.input<typeof Report>): Promise<Result> {
  const user = await requireUser();
  const p = Report.safeParse(input);
  if (!p.success) return { ok: false, message: "Choose what is wrong and describe it." };
  const r = await reportWrong(user, p.data);
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
