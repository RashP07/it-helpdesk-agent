import { Suspense } from "react";
import Link from "next/link";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { dbFor } from "@/lib/db";
import { requirePage } from "@/lib/auth/current-user";
import type { Role } from "@/lib/domain";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { RoleBadge, TEXT_LINK } from "../people";
import { SearchBox } from "./search-box";

type Props = { searchParams: Promise<{ q?: string; left?: string }> };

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

  const { q = "", left } = await searchParams;
  const query = q.trim();
  const showLeft = left === "1";
  const people = await dbFor(user.org.id).employee.findMany({
    where: {
      active: !showLeft,
      ...(query ? { OR: [{ name: { contains: query } }, { email: { contains: query.toLowerCase() } }, { title: { contains: query } }] } : {}),
    },
    include: { department: true, manager: { select: { name: true } } },
    orderBy: [{ departmentId: "asc" }, { name: "asc" }],
  });

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">Change someone&apos;s job, or offboard them. Access, approvals and teams update automatically, and you see every change before it happens.</p>
        <LinkButton variant="primary" icon={<PlusIcon />} render={<Link href="/people/new" />}>New joiner</LinkButton>
      </div>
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
      <p className="m-0 text-caption text-ink-3">{people.length} {showLeft ? "people who left" : "active people"}</p>
    </>
  );
}
