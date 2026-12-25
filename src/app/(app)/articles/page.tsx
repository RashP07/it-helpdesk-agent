import { Suspense } from "react";
import Link from "next/link";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { dbFor } from "@/lib/db";
import { READERS, type Readers } from "@/lib/docs/articles";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { TEXT_LINK } from "../people";

export default function ArticlesPage() {
  return (
    <PageShell title="Help articles">
      <Suspense fallback={<Loading />}><Content /></Suspense>
    </PageShell>
  );
}

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

async function Content() {
  const { user, allowed } = await requirePage("articles");
  if (!allowed) return <NoAccess page="Help articles" role={user.role} />;
  // At most 500 (src/lib/docs/articles.ts); the text itself isn't needed here.
  const db = dbFor(user.org.id);
  const articles = await db.article.findMany({ orderBy: [{ title: "asc" }, { id: "asc" }], select: { id: true, title: true, roles: true, updatedAt: true, updatedById: true } });
  const writers = new Map((await db.employee.findMany({ where: { id: { in: [...new Set(articles.flatMap((a) => a.updatedById ?? []))] } }, select: { id: true, name: true } })).map((e) => [e.id, e.name]));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">The agent answers how-to questions only from these. Without an article it says so and offers a ticket.</p>
        <LinkButton variant="primary" icon={<PlusIcon />} render={<Link href="/articles/new" />}>New article</LinkButton>
      </div>
      {articles.length === 0 ? (
        <Card empty><CardText>No articles yet. Start with what people ask most: Wi-Fi, VPN or passwords.</CardText></Card>
      ) : (
        <Table>
          <TableHeader><TableRow><TableHead>Article</TableHead><TableHead>Who can read it</TableHead><TableHead>Last changed</TableHead></TableRow></TableHeader>
          <TableBody>
            {articles.map((a) => (
              <TableRow key={a.id}>
                <TableCell><Link className={TEXT_LINK} href={`/articles/${a.id}`}>{a.title}</Link></TableCell>
                <TableCell><Badge tone={a.roles === "all" ? "neutral" : "info"}>{READERS[a.roles as Readers] ?? a.roles}</Badge></TableCell>
                <TableCell>{day(a.updatedAt)}<div className="text-caption text-ink-3">{(a.updatedById && writers.get(a.updatedById)) || "Loaded from files"}</div></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
