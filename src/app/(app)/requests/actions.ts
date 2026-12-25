"use server";

import { revalidatePath } from "next/cache";
import { dbFor } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth/current-user";

/** Marks the signed-in person's own updates as read. Only ever their own. */
export async function markUpdatesRead() {
  const user = await getCurrentUser();
  if (!user) return;
  await dbFor(user.org.id).notification.updateMany({ where: { employeeId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/", "layout");
}
