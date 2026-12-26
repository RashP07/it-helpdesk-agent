import { Suspense } from "react";
import Link from "next/link";
import { UploadSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { Badge, Card, CardText, LinkButton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { isoDay } from "@/lib/cover";
import { dbFor } from "@/lib/db";
import { DEVICE_TYPE_NAME, type DeviceType } from "@/lib/domain";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { PAGE_SIZE, Pager, pageFrom } from "../pager";
import { TEXT_LINK } from "../people";
import { DeviceDialog, RemoveDevice } from "./device-forms";
import { DeviceSearch } from "./device-search";

type Props = { searchParams: Promise<{ q?: string; free?: string; page?: string }> };

export default function DevicesPage({ searchParams }: Props) {
  return (
    <PageShell title="Devices">
      <Suspense fallback={<Loading />}><Content searchParams={searchParams} /></Suspense>
    </PageShell>
  );
}

const day = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

async function Content({ searchParams }: Props) {
  const { user, allowed } = await requirePage("devices");
  if (!allowed) return <NoAccess page="Devices" role={user.role} />;
  const { q = "", free, page: wanted } = await searchParams;
  const query = q.trim().slice(0, 100);
  const db = dbFor(user.org.id);
  const where = {
    ...(free === "1" ? { ownerId: null } : {}),
    ...(query ? { OR: [{ serial: { contains: query } }, { model: { contains: query } }, { owner: { is: { OR: [{ name: { contains: query } }, { email: { contains: query.toLowerCase() } }] } } }] } : {}),
  };
  const [total, toFix] = await Promise.all([db.device.count({ where }), db.fixItem.count({ where: { upload: "DEVICES" } })]);
  const page = Math.min(pageFrom(wanted), Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const devices = await db.device.findMany({ where, include: { owner: { select: { id: true, name: true, title: true, active: true, startsOn: true } } }, orderBy: [{ serial: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
  const today = isoDay(new Date());
  const href = (n: number) => `/devices?${new URLSearchParams({ ...(query && { q: query }), ...(free === "1" && { free: "1" }), page: String(n) })}`;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">Who has which laptop, monitor or phone. The agent uses this list to answer people about their own devices.</p>
        <div className="flex flex-wrap gap-2">
          <LinkButton icon={<UploadSimpleIcon />} render={<Link href="/devices/upload" />}>Upload a list</LinkButton>
          <DeviceDialog />
        </div>
      </div>
      {toFix > 0 && <p className="m-0 text-small"><Link className={TEXT_LINK} href="/people/to-fix">{toFix} {toFix === 1 ? "thing" : "things"} to fix from your last upload</Link></p>}
      <DeviceSearch initial={query} free={free === "1"} />
      {devices.length === 0 ? (
        <Card empty><CardText>{query || free ? "No device matches." : "No devices yet. Upload your list, or add one."}</CardText></Card>
      ) : (
        <Table>
          <TableHeader>
            <TableRow><TableHead>Device</TableHead><TableHead>Who has it</TableHead><TableHead>Warranty</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {devices.map((d) => (
              <TableRow key={d.id}>
                <TableCell>{d.model}<div className="text-caption text-ink-3">{DEVICE_TYPE_NAME[d.type as DeviceType]} <span className="mono">{d.serial}</span></div></TableCell>
                <TableCell>
                  {d.owner ? <Link className={TEXT_LINK} href={`/people/${d.owner.id}`}>{d.owner.name}</Link> : <span className="text-ink-3">Nobody</span>}
                  {d.owner && !d.owner.active && (d.owner.startsOn ? <Badge className="ms-2">Starts {isoDay(d.owner.startsOn)}</Badge> : <Badge tone="warning" className="ms-2">Left, not returned</Badge>)}
                </TableCell>
                <TableCell>
                  {d.warrantyEndsAt ? day(d.warrantyEndsAt) : <span className="text-ink-3">Not known</span>}
                  {d.warrantyEndsAt && isoDay(d.warrantyEndsAt) < today && <Badge className="ms-2">Ended</Badge>}
                </TableCell>
                <TableCell className="w-px whitespace-nowrap">
                  <div className="flex gap-1">
                    <DeviceDialog device={{
                      id: d.id, serial: d.serial, model: d.model, type: d.type as DeviceType, owner: d.owner && { value: d.owner.id, label: d.owner.name, meta: d.owner.title },
                      purchased: d.purchasedAt ? isoDay(d.purchasedAt) : "", warranty: d.warrantyEndsAt ? isoDay(d.warrantyEndsAt) : "",
                    }} />
                    <RemoveDevice id={d.id} name={`${d.model}, ${d.serial}`} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Pager page={page} total={total} noun="devices" href={href} />
    </>
  );
}
