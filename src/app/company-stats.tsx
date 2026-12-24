import { io } from "next/cache";
import { Card, CardBody, CardHead, CardSub, CardTitle, KeyValue, KeyValueItem } from "@/components";
import { db } from "@/lib/db";

/** Live counts from the database (Stage 2), to show the seeded company is there. */
export async function CompanyStats() {
  // Read the database when someone visits. Without this, the build saves the answer into the page for good.
  await io();
  const [employees, departments, apps, devices, openTickets, pendingApprovals] = await Promise.all([
    db.employee.count({ where: { active: true } }),
    db.department.count(),
    db.app.count(),
    db.device.count(),
    db.ticket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
    db.approval.count({ where: { status: "PENDING" } }),
  ]);

  return (
    <Card>
      <CardBody>
        <CardHead>
          <div className="flex min-w-0 flex-col">
            <CardTitle>Acme Corp</CardTitle>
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
