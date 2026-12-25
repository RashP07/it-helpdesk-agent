import { io } from "next/cache";
import { Card, CardBody, CardHead, CardSub, CardTitle, KeyValue, KeyValueItem } from "@/components";
import { dbFor } from "@/lib/db";

/** Live counts for one company, to show the seeded data is there and that each company has its own. */
export async function CompanyStats({ orgId }: { orgId: string }) {
  // Read the database when someone visits. Without this, the build saves the answer into the page for good.
  await io();
  const db = dbFor(orgId);
  const [company, employees, departments, apps, devices, openTickets, pendingApprovals] = await Promise.all([
    db.organization.findFirst(),
    db.employee.count({ where: { active: true } }),
    db.department.count(),
    db.app.count(),
    db.device.count(),
    db.ticket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
    db.approval.count({ where: { status: "PENDING" } }),
  ]);
  if (!company) return null;

  return (
    <Card>
      <CardBody>
        <CardHead>
          <div className="flex min-w-0 flex-col">
            <CardTitle>{company.name}</CardTitle>
            <CardSub>Fictional company in the database</CardSub>
          </div>
        </CardHead>
        <KeyValue>
          <KeyValueItem label="Employees" numeric>{employees}</KeyValueItem>
          <KeyValueItem label="Departments" numeric>{departments}</KeyValueItem>
          <KeyValueItem label="Apps with policies" numeric>{apps}</KeyValueItem>
          <KeyValueItem label="Devices" numeric>{devices}</KeyValueItem>
          <KeyValueItem label="Open tickets" numeric>{openTickets}</KeyValueItem>
          <KeyValueItem label="Pending approvals" numeric>{pendingApprovals}</KeyValueItem>
        </KeyValue>
      </CardBody>
    </Card>
  );
}
