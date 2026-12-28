import { getCurrentUser } from "@/lib/auth/current-user";
import { menuCounts } from "@/lib/menu-counts";

/** The numbers in the menu, for the person signed in. The menu asks again now and then, so new work shows without a reload. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Not signed in." }, { status: 401 });
  return Response.json(await menuCounts(user), { headers: { "Cache-Control": "no-store" } });
}
