import { Suspense } from "react";
import Link from "next/link";
import { io } from "next/cache";
import { Callout } from "@/components";
import { REASONS } from "@/lib/auth/accounts";
import { signUpOpen } from "@/lib/auth/mode";
import { AuthPage, Problem, WaysIn } from "../auth-parts";
import { TEXT_LINK } from "../(app)/people";

type Props = { searchParams: Promise<{ error?: string }> };

export default function SignUpPage({ searchParams }: Props) {
  return (
    <AuthPage title="Create your company" lead="Start with your work email. We'll send you a code. Next you name your company, and you become its first admin.">
      <Suspense fallback={<p className="text-small text-ink-3">Loading…</p>}>
        <Content searchParams={searchParams} />
      </Suspense>
      <p className="m-0 text-small text-ink-2">
        Already have an account? <Link className={TEXT_LINK} href="/login">Sign in</Link>
      </p>
    </AuthPage>
  );
}

async function Content({ searchParams }: Props) {
  await io();
  if (!signUpOpen()) return <Callout tone="info" title="Not open yet">{REASONS.signup_closed}</Callout>;
  return (
    <>
      <Problem error={(await searchParams).error} />
      <WaysIn intent={{ kind: "signup" }} />
    </>
  );
}
