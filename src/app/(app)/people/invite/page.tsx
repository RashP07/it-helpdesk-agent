import { Suspense } from "react";
import Link from "next/link";
import { Callout } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { emailOn } from "@/lib/email";
import { inviteOverview } from "@/lib/invite-many";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { TEXT_LINK } from "../../people";
import { InviteForm } from "./invite-form";

export default function InvitePage() {
  return (
    <PageShell title="Invite people">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

const say = (n: number) => n.toLocaleString("en-IN");

async function Content() {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;
  const { people, canSignIn, invited, choices } = await inviteOverview(user);
  return (
    <>
      <p className="m-0 text-ink-2">
        {say(canSignIn)} of {say(people)} people can sign in.{invited > 0 && ` ${say(invited)} more ${invited === 1 ? "has" : "have"} a link they haven't used yet.`}
      </p>
      {emailOn() ? (
        <>
          <Callout tone="info" title="Test mode: nothing is really sent">
            There&apos;s no mail service yet, so the emails are only kept here.{" "}
            {user.orgAdmin ? <>Read them under <Link className={TEXT_LINK} href="/settings/emails">Settings, Emails</Link>.</> : "A company admin can read them in Settings."}
          </Callout>
          <InviteForm choices={choices} />
          <p className="m-0 text-small text-ink-2">Everyone gets their own link by email. It works once, for 7 days, and only with their own email address. Whoever doesn&apos;t use it is reminded twice. People who can already sign in, or still have a working link, are left out.</p>
        </>
      ) : (
        <Callout tone="warning" title="Emails can't be sent yet">
          Until a mail service is connected, open someone&apos;s page under <Link className={TEXT_LINK} href="/people">People</Link>, make their link there, and send it to them yourself.
        </Callout>
      )}
    </>
  );
}
