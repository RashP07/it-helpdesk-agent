import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Callout } from "@/components";
import { CODE_MINUTES } from "@/lib/auth/codes";
import { demoSignInOn } from "@/lib/auth/mode";
import { readCodeTrip, waitFor } from "@/lib/auth/session";
import { TEXT_LINK } from "../../(app)/people";
import { AuthPage } from "../../auth-parts";
import { CodeForm } from "./code-form";

export const metadata: Metadata = { title: "Enter your code" };

export default function CodePage() {
  return (
    <Suspense fallback={<AuthPage title="Check your email" lead="Loading…">{null}</AuthPage>}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const trip = await readCodeTrip();
  if (!trip) redirect("/login");
  const back = trip.intent.kind === "signup" ? "/signup" : "/login";
  return (
    <AuthPage title="Check your email" lead={<>We sent a 6-digit code to <strong className="break-words font-heading text-ink">{trip.email}</strong>. It works for {CODE_MINUTES} minutes.</>}>
      {demoSignInOn() && trip.shown && (
        <Callout tone="info" title={`Your code is ${trip.shown.slice(0, 3)} ${trip.shown.slice(3)}`}>No email was really sent. The code is shown here only while the app runs on your own computer, never in the live app.</Callout>
      )}
      <CodeForm key={trip.id} wait={waitFor(trip)} />
      <p className="m-0 text-small text-ink-2">
        Nothing arrived? Look in your spam folder, and check that the email above is right. <Link className={TEXT_LINK} href={back}>Use a different email</Link>
      </p>
    </AuthPage>
  );
}
