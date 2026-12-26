import { Suspense } from "react";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { formOptions } from "../options";
import { JoinForm } from "../join-form";

export default function NewJoinerPage() {
  return (
    <PageShell title="New joiner">
      <Suspense fallback={<Loading />}>
        <Content />
      </Suspense>
    </PageShell>
  );
}

async function Content() {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;
  return (
    <>
      <p className="m-0 text-ink-2">They get the company&apos;s low-risk apps on their first day, and IT gets a ticket to prepare a laptop. Other apps go through approval as usual. After that you can make their invite link.</p>
      <JoinForm options={await formOptions(user)} />
    </>
  );
}
