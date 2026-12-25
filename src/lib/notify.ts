import type { OrgTx } from "@/lib/db";

/** Tells someone what happened, on their My requests page. A failed message never undoes the action. */
export async function notify(db: OrgTx, employeeId: string, text: string) {
  try {
    await db.notification.create({ data: { employeeId, text } });
  } catch (err) {
    console.error("Couldn't save notification", err);
  }
}
