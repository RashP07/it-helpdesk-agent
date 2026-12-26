// Google and Microsoft send people back here. Nothing in the address is trusted: it's checked against
// the encrypted cookie from when this same browser left, and the answer's signature is verified.

import { redirect } from "next/navigation";
import { backTo, finishSignIn } from "@/lib/auth/finish";
import { appUrl } from "@/lib/auth/app-url";
import { completeSignIn } from "@/lib/auth/oidc";
import { takeTrip } from "@/lib/auth/session";

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const trip = await takeTrip();
  if (!trip || trip.handshake.provider !== (await params).provider) redirect("/login?error=sign_in_failed");

  let to: string;
  try {
    const identity = await completeSignIn(trip.handshake, new URL(req.url).search, appUrl(req.headers.get("host")));
    to = await finishSignIn(identity, trip.intent);
  } catch (err) {
    // The message says which check failed. It never holds a token.
    console.error(`${trip.handshake.provider} sign-in refused:`, err instanceof Error ? err.message : err);
    to = backTo(trip.intent, "sign_in_failed");
  }
  redirect(to);
}
