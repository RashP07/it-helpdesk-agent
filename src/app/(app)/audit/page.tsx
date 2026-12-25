import { Suspense } from "react";
import { Badge, Card, CardText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components";
import { dbFor } from "@/lib/db";
import { requirePage } from "@/lib/auth/current-user";
import { Loading, NoAccess, PageShell } from "../page-shell";

export default function AuditPage() {
  return (
    <PageShell title="Audit log">
      <Suspense fallback={<Loading />}>
        <AuditContent />
      </Suspense>
    </PageShell>
  );
}

const OUTCOME_TONE = {
  SUCCESS: "ok",
  APPROVED: "ok",
  PENDING_APPROVAL: "warning",
  DENIED_BY_POLICY: "danger",
  DENIED: "danger",
  ERROR: "danger",
  STARTED: "warning",
} as const;

async function AuditContent() {
  const { user, allowed } = await requirePage("audit");
  if (!allowed) return <NoAccess page="the audit log" role={user.role} />;

  const logs = await dbFor(user.org.id).auditLog.findMany({ include: { actor: true }, orderBy: { createdAt: "desc" }, take: 100 });

  if (logs.length === 0) {
    return <Card empty><CardText>No events yet. Every tool call the agent makes is recorded here.</CardText></Card>;
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>Who</TableHead>
          <TableHead>Action</TableHead>
          <TableHead>Outcome</TableHead>
          <TableHead>Detail</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((l) => (
          <TableRow key={l.id}>
            <TableCell>{l.createdAt.toISOString().slice(0, 16).replace("T", " ")}</TableCell>
            <TableCell>{l.actor.name}</TableCell>
            <TableCell className="mono text-caption">{l.action}</TableCell>
            <TableCell>
              <Badge tone={OUTCOME_TONE[l.outcome as keyof typeof OUTCOME_TONE] ?? "neutral"}>
                {l.outcome === "STARTED" ? "not finished" : l.outcome.replaceAll("_", " ").toLowerCase()}
              </Badge>
            </TableCell>
            <TableCell truncate className="min-w-40 text-small text-ink-2">{l.detail ?? ""}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
