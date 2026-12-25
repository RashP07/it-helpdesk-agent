import { Suspense } from "react";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { ArticleForm } from "../article-form";

export default function NewArticlePage() {
  return (
    <PageShell title="New article">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

async function Content() {
  const { user, allowed } = await requirePage("articles");
  if (!allowed) return <NoAccess page="Help articles" role={user.role} />;
  return <ArticleForm />;
}
