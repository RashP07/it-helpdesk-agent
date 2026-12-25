import { Suspense } from "react";
import Link from "next/link";
import { PlusIcon, UploadSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { dbFor } from "@/lib/db";
import { requirePage } from "@/lib/auth/current-user";
import type { Role } from "@/lib/domain";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../pager";
import { RoleBadge, TEXT_LINK } from "../people";
import { SearchBox } from "./search-box";

type Props = { searchParams: Promise<{ q?: string; left?: string; page?: string }> };

export default function PeoplePage({ searchParams }: Props) {
  return (
    <PageShell title="People">
      <Suspense fallback={<Loading />}>
        <PeopleContent searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}

async function PeopleContent({ searchParams }: Props) {
  const { user, allowed } = await requirePage("people");
  if (!allowed) return <NoAccess page="People" role={user.role} />;

  const { q = "", left, page: wanted } = await searchParams;
  const query = q.trim();
  const showLeft = left === "1";
  const db = dbFor(user.org.id);
  const where = {
    active: !showLeft,
    ...(query ? { OR: [{ name: { contains: query } }, { email: { contains: query.toLowerCase() } }, { title: { contains: query } }, { employeeNumber: query }, { department: { name: { contains: query } } }] } : {}),
  };
  const [total, toFix] = await Promise.all([db.employee.count({ where }), db.fixItem.count({ where: { upload: { not: "DEVICES" } } })]);
  const page = Math.min(pageFrom(wanted), Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const people = await db.employee.findMany({
    where,
    include: { department: true, manager: { select: { name: true } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  const href = (n: number) => `/people?${new URLSearchParams({ ...(query && { q: query }), ...(showLeft && { left: "1" }), page: String(n) })}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">Change someone&apos;s job, or offboard them. Access, approvals and teams update automatically, and you see every change before it happens.</p>
        <div className="flex gap-2">
          <LinkButton icon={<UploadSimpleIcon />} render={<Link href="/people/upload" />}>Upload a list</LinkButton>
          <LinkButton icon={<UploadSimpleIcon />} render={<Link href="/devices/access" />}>Upload who has which app</LinkButton>
          <LinkButton variant="primary" icon={<PlusIcon />} render={<Link href="/people/new" />}>New joiner</LinkButton>
        </div>
      </div>
      {toFix > 0 && <p className="m-0 text-small"><Link className={TEXT_LINK} href="/people/to-fix">{toFix} {toFix === 1 ? "thing" : "things"} to fix from your last upload</Link></p>}
      <SearchBox initial={query} showLeft={showLeft} />
      {people.length === 0 ? (
        <Card empty><CardText>No one matches.</CardText></Card>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>Department</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Manager</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <Link className={TEXT_LINK} href={`/people/${p.id}`}>{p.name}</Link>
                  {!p.active && <Badge className="ms-2">Left</Badge>}
                </TableCell>
                <TableCell truncate className="max-w-48">{p.title}</TableCell>
                <TableCell>{p.department.name}</TableCell>
                <TableCell><RoleBadge role={p.role as Role} /></TableCell>
                <TableCell className="text-ink-2">{p.manager?.name ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Pager page={page} total={total} noun={showLeft ? "people who left" : "active people"} href={href} />
    </>
  );
}
