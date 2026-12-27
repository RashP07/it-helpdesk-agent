import { Suspense } from "react";
import Link from "next/link";
import { Badge, Card, CardText, KeyValue, KeyValueItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { requirePage } from "@/lib/auth/current-user";
import { myProfile } from "@/lib/my-profile";
import { Loading, NoAccess, PageShell } from "../page-shell";
import { RoleBadge, TEXT_LINK } from "../people";
import { WrongDialog } from "./wrong-dialog";

export default function ProfilePage() {
  return (
    <PageShell title="My profile">
      <Suspense fallback={<Loading />}>
        <ProfileContent />
      </Suspense>
    </PageShell>
  );
}

const TYPE: Record<string, string> = { LAPTOP: "Laptop", MONITOR: "Monitor", PHONE: "Phone", TABLET: "Tablet", OTHER: "Other" };

async function ProfileContent() {
  const { user, allowed } = await requirePage("profile");
  if (!allowed) return <NoAccess page="My profile" role={user.role} />;
  const p = await myProfile(user); // the signed-in person, never an id from the address

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 text-ink-2">What {user.org.name} has recorded about you. Your IT team keeps it up to date.</p>
        <WrongDialog />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">My details</h2>
        <Card className="px-4">
          <KeyValue>
            <KeyValueItem label="Name"><span className="inline-flex flex-wrap items-center gap-2">{user.name}<RoleBadge role={user.role} />{user.orgAdmin && <Badge tone="live">Company admin</Badge>}</span></KeyValueItem>
            <KeyValueItem label="Work email" mono>{user.email}</KeyValueItem>
            <KeyValueItem label="Job title">{user.title}</KeyValueItem>
            <KeyValueItem label="Department">{user.department.name}</KeyValueItem>
            <KeyValueItem label="Office">{p.office}</KeyValueItem>
            <KeyValueItem label="Manager">{p.manager ? <span className="whitespace-normal break-words">{p.manager.name} <span className="text-ink-3">{p.manager.email}</span></span> : "No manager recorded"}</KeyValueItem>
            {p.team.length > 0 && <KeyValueItem label="My team"><span className="whitespace-normal">{p.team.join(", ")}</span></KeyValueItem>}
            {p.employeeNumber && <KeyValueItem label="Employee number">{p.employeeNumber}</KeyValueItem>}
          </KeyValue>
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">My devices</h2>
        {p.devices.length === 0 ? (
          <Card empty><CardText>No device is recorded for you. If you have one, choose “Something is wrong” so IT can add it.</CardText></Card>
        ) : (
          <Table>
            <TableHeader><TableRow><TableHead>Device</TableHead><TableHead>Serial number</TableHead><TableHead>Warranty</TableHead></TableRow></TableHeader>
            <TableBody>
              {p.devices.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>{d.model}<div className="text-caption text-ink-3">{TYPE[d.type] ?? "Other"}</div></TableCell>
                  <TableCell>{d.serial}</TableCell>
                  <TableCell><Badge tone={d.warranty.tone}>{d.warranty.text}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-heading">My apps</h2>
        {p.apps.length === 0 ? (
          <Card empty><CardText>You have no apps yet. Ask for one in the <Link className={TEXT_LINK} href="/chat">chat</Link>.</CardText></Card>
        ) : (
          <>
            <Table>
              <TableHeader><TableRow><TableHead>App</TableHead><TableHead>How you got it</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {p.apps.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="whitespace-normal">{a.name}<div className="text-caption text-ink-3">{a.description}</div></TableCell>
                    <TableCell>{a.how}</TableCell>
                    <TableCell>{a.install ? <><Badge tone="warning">{a.install.text}</Badge><div className="mt-1 text-caption text-ink-3">Ticket #{a.install.number}</div></> : <Badge tone="ok">You have it</Badge>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="m-0 text-small text-ink-2">Need another app? Ask in the <Link className={TEXT_LINK} href="/chat">chat</Link>. Requests still waiting are under <Link className={TEXT_LINK} href="/requests">My requests</Link>.</p>
          </>
        )}
      </section>
    </>
  );
}
