import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import type { Readers } from "@/lib/docs/articles";
import { Loading, NoAccess, PageShell } from "../../page-shell";
import { ArticleForm } from "../article-form";

type Props = { params: Promise<{ id: string }> };

export default function ArticlePage({ params }: Props) {
  return (
    <PageShell title="Edit article">
      <Suspense fallback={<Loading />}><Content params={params} /></Suspense>
    </PageShell>
  );
}

async function Content({ params }: Props) {
  const { user, allowed } = await requirePage("articles");
  if (!allowed) return <NoAccess page="Help articles" role={user.role} />;
  const a = await dbFor(user.org.id).article.findUnique({ where: { id: (await params).id } });
  if (!a) notFound();
  return <ArticleForm article={{ id: a.id, title: a.title, body: a.body, roles: a.roles as Readers, seen: a.updatedAt.toISOString() }} />;
}
