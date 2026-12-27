import { Suspense } from "react";
import type { Metadata } from "next";
import { io } from "next/cache";
import Link from "next/link";
import { Callout } from "@/components";
import { REASONS, readInvite } from "@/lib/auth/accounts";
import { TEXT_LINK } from "../../(app)/people";
import { AuthPage, Problem, WaysIn } from "../../auth-parts";

// The address holds the invite itself: don't send it to other sites or let search engines keep it.
export const metadata: Metadata = { title: "Your invite", referrer: "strict-origin", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ error?: string }> };

export default function InvitePage(props: Props) {
  return (
    <Suspense fallback={<AuthPage title="Your invite" lead="Loading…">{null}</AuthPage>}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: Props) {
  await io();
  const { token } = await params;
  const invite = await readInvite(token);
  if (!invite) {
    return (
      <AuthPage title="This link doesn't work" lead="Nothing is wrong with your account.">
        <Callout tone="warning" title="Try your work email">{REASONS.bad_invite}</Callout>
        <p className="m-0"><Link className={TEXT_LINK} href="/login">Go to sign in</Link></p>
      </AuthPage>
    );
  }
  return (
    <AuthPage title={`Join ${invite.company}`} lead={<>Hi {invite.name.split(" ")[0]}. We&apos;ll send a code to <strong className="break-words font-heading text-ink">{invite.email}</strong> to check that it&apos;s you.</>}>
      <Problem error={(await searchParams).error} />
      <WaysIn intent={{ kind: "invite", token }} email={invite.email} />
    </AuthPage>
  );
}
