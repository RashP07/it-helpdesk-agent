import { Suspense } from "react";
import { Callout } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { questionOf } from "@/lib/feedback";
import { canOpenPage } from "@/lib/permissions";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { ArticleForm } from "../article-form";

type Search = { searchParams: Promise<{ from?: string }> };

export default function NewArticlePage({ searchParams }: Search) {
  return (
    <PageShell title="New article">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

async function Content({ searchParams }: Search) {
  const { user, allowed } = await requirePage("articles");
  if (!allowed) return <NoAccess page="Help articles" role={user.role} />;
  // Opened from a bad answer: show what was asked. Only IT reads feedback.
  const { from } = await searchParams;
  const question = from && canOpenPage(user, "feedback") ? await questionOf(user, from) : null;
  return (
    <>
      {question && <Callout title="Someone asked"><span className="whitespace-pre-wrap break-words">{question}</span></Callout>}
      <ArticleForm />
    </>
  );
}
