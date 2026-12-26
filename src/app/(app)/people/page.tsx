import { Suspense } from "react";
import Link from "next/link";
import { EnvelopeSimpleIcon, PlusIcon, UploadSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { dbFor } from "@/lib/db";
import { sayDay } from "@/lib/days";
import { requirePage } from "@/lib/auth/current-user";
import type { Role } from "@/lib/domain";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../pager";
import { RoleBadge, TEXT_LINK } from "../people";
import { SearchBox, type Show } from "./search-box";

type Props = { searchParams: Promise<{ q?: string; show?: string; page?: string }> };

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

  const { q = "", show: shown, page: wanted } = await searchParams;
  const query = q.trim();
  const show: Show = shown === "left" || shown === "coming" ? shown : "active";
  const db = dbFor(user.org.id);
  const where = {
    active: show === "active",
    ...(show === "active" ? {} : { startsOn: show === "coming" ? { not: null } : null }),
    ...(query ? { OR: [{ name: { contains: query } }, { email: { contains: query.toLowerCase() } }, { title: { contains: query } }, { employeeNumber: query }, { department: { name: { contains: query } } }] } : {}),
  };
  const [total, toFix] = await Promise.all([db.employee.count({ where }), db.fixItem.count({ where: { upload: { not: "DEVICES" } } })]);
  const page = Math.min(pageFrom(wanted), Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const people = await db.employee.findMany({
    where,
    include: { department: true, manager: { select: { name: true } } },
    orderBy: [...(show === "coming" ? [{ startsOn: "asc" as const }] : []), { name: "asc" }, { id: "asc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });
  const href = (n: number) => `/people?${new URLSearchParams({ ...(query && { q: query }), ...(show !== "active" && { show }), page: String(n) })}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">Change someone&apos;s job, or offboard them. Access, approvals and teams update automatically, and you see every change before it happens.</p>
        <div className="flex flex-wrap gap-2">
          <LinkButton icon={<UploadSimpleIcon />} render={<Link href="/people/upload" />}>Upload a list</LinkButton>
          <LinkButton icon={<UploadSimpleIcon />} render={<Link href="/devices/access" />}>Upload who has which app</LinkButton>
          <LinkButton icon={<EnvelopeSimpleIcon />} render={<Link href="/people/invite" />}>Invite people</LinkButton>
          <LinkButton variant="primary" icon={<PlusIcon />} render={<Link href="/people/new" />}>New joiner</LinkButton>
        </div>
      </div>
      {toFix > 0 && <p className="m-0 text-small"><Link className={TEXT_LINK} href="/people/to-fix">{toFix} {toFix === 1 ? "thing" : "things"} to fix from your last upload</Link></p>}
      <SearchBox initial={query} show={show} />
      {people.length === 0 ? (
        <Card empty><CardText>{show === "coming" && !query ? "Nobody has a first day in the future." : "No one matches."}</CardText></Card>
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
                  {!p.active && (p.startsOn ? <Badge tone="info" className="ms-2">Starts {sayDay(p.startsOn)}</Badge> : <Badge className="ms-2">Left</Badge>)}
                  {p.active && p.endsOn && p.id !== user.id && <Badge tone="warning" className="ms-2">Last day {sayDay(p.endsOn)}</Badge>}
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
      <Pager page={page} total={total} noun={{ active: "active people", coming: "people starting later", left: "people who left" }[show]} href={href} />
    </>
  );
}
