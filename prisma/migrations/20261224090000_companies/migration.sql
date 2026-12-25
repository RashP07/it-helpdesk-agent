-- Every row now belongs to a company. Rows that exist today are Acme Corp's: they are kept and given to it.

-- CreateTable
CREATE TABLE "Organization" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Only when there is data to own: a new, empty database gets its companies from the seed or from sign-up.
INSERT INTO "Organization" ("id", "name")
SELECT 'acme', 'Acme Corp'
WHERE EXISTS (SELECT 1 FROM "Department") OR EXISTS (SELECT 1 FROM "App") OR EXISTS (SELECT 1 FROM "DocChunk");

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_App" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "risk" TEXT NOT NULL,
    "allStaff" BOOLEAN NOT NULL DEFAULT false,
    "needsInstall" BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY ("orgId", "id"),
    CONSTRAINT "App_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_App" ("orgId", "allStaff", "description", "id", "name", "needsInstall", "risk") SELECT 'acme', "allStaff", "description", "id", "name", "needsInstall", "risk" FROM "App";
DROP TABLE "App";
ALTER TABLE "new_App" RENAME TO "App";
CREATE UNIQUE INDEX "App_orgId_name_key" ON "App"("orgId", "name");
CREATE TABLE "new_AppDepartment" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "appId" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,

    PRIMARY KEY ("orgId", "appId", "departmentId"),
    CONSTRAINT "AppDepartment_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AppDepartment_orgId_appId_fkey" FOREIGN KEY ("orgId", "appId") REFERENCES "App" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AppDepartment_orgId_departmentId_fkey" FOREIGN KEY ("orgId", "departmentId") REFERENCES "Department" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AppDepartment" ("orgId", "appId", "departmentId") SELECT 'acme', "appId", "departmentId" FROM "AppDepartment";
DROP TABLE "AppDepartment";
ALTER TABLE "new_AppDepartment" RENAME TO "AppDepartment";
CREATE TABLE "new_Approval" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "requesterId" TEXT NOT NULL,
    "approverId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "needsItReview" BOOLEAN NOT NULL DEFAULT false,
    "managerApprovedById" TEXT,
    "managerApprovedAt" DATETIME,
    "decidedById" TEXT,
    "decisionNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME,
    CONSTRAINT "Approval_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Approval_orgId_requesterId_fkey" FOREIGN KEY ("orgId", "requesterId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Approval_orgId_approverId_fkey" FOREIGN KEY ("orgId", "approverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Approval_orgId_managerApprovedById_fkey" FOREIGN KEY ("orgId", "managerApprovedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Approval_orgId_decidedById_fkey" FOREIGN KEY ("orgId", "decidedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Approval_orgId_appId_fkey" FOREIGN KEY ("orgId", "appId") REFERENCES "App" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Approval" ("orgId", "appId", "approverId", "createdAt", "decidedAt", "decidedById", "decisionNote", "id", "managerApprovedAt", "managerApprovedById", "needsItReview", "reason", "requesterId", "status") SELECT 'acme', "appId", "approverId", "createdAt", "decidedAt", "decidedById", "decisionNote", "id", "managerApprovedAt", "managerApprovedById", "needsItReview", "reason", "requesterId", "status" FROM "Approval";
DROP TABLE "Approval";
ALTER TABLE "new_Approval" RENAME TO "Approval";
CREATE INDEX "Approval_orgId_approverId_status_idx" ON "Approval"("orgId", "approverId", "status");
CREATE INDEX "Approval_orgId_requesterId_idx" ON "Approval"("orgId", "requesterId");
CREATE UNIQUE INDEX "Approval_orgId_id_key" ON "Approval"("orgId", "id");
CREATE TABLE "new_AuditLog" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "input" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AuditLog_orgId_actorId_fkey" FOREIGN KEY ("orgId", "actorId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_AuditLog" ("orgId", "action", "actorId", "createdAt", "detail", "id", "input", "outcome") SELECT 'acme', "action", "actorId", "createdAt", "detail", "id", "input", "outcome" FROM "AuditLog";
DROP TABLE "AuditLog";
ALTER TABLE "new_AuditLog" RENAME TO "AuditLog";
CREATE INDEX "AuditLog_orgId_actorId_createdAt_idx" ON "AuditLog"("orgId", "actorId", "createdAt");
CREATE INDEX "AuditLog_orgId_createdAt_idx" ON "AuditLog"("orgId", "createdAt");
CREATE TABLE "new_Conversation" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "title" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Conversation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Conversation_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Conversation" ("orgId", "createdAt", "employeeId", "id", "title", "updatedAt") SELECT 'acme', "createdAt", "employeeId", "id", "title", "updatedAt" FROM "Conversation";
DROP TABLE "Conversation";
ALTER TABLE "new_Conversation" RENAME TO "Conversation";
CREATE INDEX "Conversation_orgId_employeeId_updatedAt_idx" ON "Conversation"("orgId", "employeeId", "updatedAt");
CREATE UNIQUE INDEX "Conversation_orgId_id_key" ON "Conversation"("orgId", "id");
CREATE TABLE "new_Department" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    PRIMARY KEY ("orgId", "id"),
    CONSTRAINT "Department_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Department" ("orgId", "id", "name") SELECT 'acme', "id", "name" FROM "Department";
DROP TABLE "Department";
ALTER TABLE "new_Department" RENAME TO "Department";
CREATE UNIQUE INDEX "Department_orgId_name_key" ON "Department"("orgId", "name");
CREATE TABLE "new_Device" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "serial" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "purchasedAt" DATETIME NOT NULL,
    "warrantyEndsAt" DATETIME NOT NULL,
    "ownerId" TEXT NOT NULL,
    CONSTRAINT "Device_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Device_orgId_ownerId_fkey" FOREIGN KEY ("orgId", "ownerId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Device" ("orgId", "id", "model", "ownerId", "purchasedAt", "serial", "type", "warrantyEndsAt") SELECT 'acme', "id", "model", "ownerId", "purchasedAt", "serial", "type", "warrantyEndsAt" FROM "Device";
DROP TABLE "Device";
ALTER TABLE "new_Device" RENAME TO "Device";
CREATE INDEX "Device_orgId_ownerId_idx" ON "Device"("orgId", "ownerId");
CREATE UNIQUE INDEX "Device_orgId_serial_key" ON "Device"("orgId", "serial");
CREATE TABLE "new_DocChunk" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "docSlug" TEXT NOT NULL,
    "docTitle" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "roles" TEXT NOT NULL,
    "embedding" BLOB NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DocChunk_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_DocChunk" ("orgId", "content", "createdAt", "docSlug", "docTitle", "embedding", "id", "model", "roles", "section") SELECT 'acme', "content", "createdAt", "docSlug", "docTitle", "embedding", "id", "model", "roles", "section" FROM "DocChunk";
DROP TABLE "DocChunk";
ALTER TABLE "new_DocChunk" RENAME TO "DocChunk";
CREATE INDEX "DocChunk_orgId_model_idx" ON "DocChunk"("orgId", "model");
CREATE TABLE "new_Employee" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'EMPLOYEE',
    "location" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "departmentId" TEXT NOT NULL,
    "managerId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Employee_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_departmentId_fkey" FOREIGN KEY ("orgId", "departmentId") REFERENCES "Department" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_managerId_fkey" FOREIGN KEY ("orgId", "managerId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Employee" ("orgId", "active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "role", "title") SELECT 'acme', "active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "role", "title" FROM "Employee";
DROP TABLE "Employee";
ALTER TABLE "new_Employee" RENAME TO "Employee";
CREATE INDEX "Employee_orgId_departmentId_idx" ON "Employee"("orgId", "departmentId");
CREATE INDEX "Employee_orgId_managerId_idx" ON "Employee"("orgId", "managerId");
CREATE UNIQUE INDEX "Employee_orgId_id_key" ON "Employee"("orgId", "id");
CREATE UNIQUE INDEX "Employee_orgId_email_key" ON "Employee"("orgId", "email");
CREATE TABLE "new_Grant" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "grantedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    CONSTRAINT "Grant_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Grant_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Grant_orgId_appId_fkey" FOREIGN KEY ("orgId", "appId") REFERENCES "App" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Grant" ("orgId", "appId", "employeeId", "grantedAt", "id", "source") SELECT 'acme', "appId", "employeeId", "grantedAt", "id", "source" FROM "Grant";
DROP TABLE "Grant";
ALTER TABLE "new_Grant" RENAME TO "Grant";
CREATE UNIQUE INDEX "Grant_employeeId_appId_key" ON "Grant"("employeeId", "appId");
CREATE TABLE "new_Message" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Message_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Message_orgId_conversationId_fkey" FOREIGN KEY ("orgId", "conversationId") REFERENCES "Conversation" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Message" ("orgId", "content", "conversationId", "createdAt", "id", "role") SELECT 'acme', "content", "conversationId", "createdAt", "id", "role" FROM "Message";
DROP TABLE "Message";
ALTER TABLE "new_Message" RENAME TO "Message";
CREATE INDEX "Message_orgId_conversationId_createdAt_idx" ON "Message"("orgId", "conversationId", "createdAt");
CREATE INDEX "Message_orgId_createdAt_idx" ON "Message"("orgId", "createdAt");
CREATE TABLE "new_Notification" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" DATETIME,
    CONSTRAINT "Notification_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Notification_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Notification" ("orgId", "createdAt", "employeeId", "id", "readAt", "text") SELECT 'acme', "createdAt", "employeeId", "id", "readAt", "text" FROM "Notification";
DROP TABLE "Notification";
ALTER TABLE "new_Notification" RENAME TO "Notification";
CREATE INDEX "Notification_orgId_employeeId_createdAt_idx" ON "Notification"("orgId", "employeeId", "createdAt");
CREATE TABLE "new_RoleHistory" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "oldTitle" TEXT,
    "newTitle" TEXT,
    "oldRole" TEXT,
    "newRole" TEXT,
    "oldDepartmentId" TEXT,
    "newDepartmentId" TEXT,
    "oldManagerId" TEXT,
    "newManagerId" TEXT,
    "oldLocation" TEXT,
    "newLocation" TEXT,
    "effectiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "changedById" TEXT,
    CONSTRAINT "RoleHistory_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RoleHistory_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RoleHistory_orgId_changedById_fkey" FOREIGN KEY ("orgId", "changedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_RoleHistory" ("orgId", "changedById", "effectiveAt", "employeeId", "event", "id", "newDepartmentId", "newLocation", "newManagerId", "newRole", "newTitle", "oldDepartmentId", "oldLocation", "oldManagerId", "oldRole", "oldTitle", "source") SELECT 'acme', "changedById", "effectiveAt", "employeeId", "event", "id", "newDepartmentId", "newLocation", "newManagerId", "newRole", "newTitle", "oldDepartmentId", "oldLocation", "oldManagerId", "oldRole", "oldTitle", "source" FROM "RoleHistory";
DROP TABLE "RoleHistory";
ALTER TABLE "new_RoleHistory" RENAME TO "RoleHistory";
CREATE INDEX "RoleHistory_orgId_employeeId_effectiveAt_idx" ON "RoleHistory"("orgId", "employeeId", "effectiveAt");
CREATE TABLE "new_Ticket" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "requesterId" TEXT NOT NULL,
    "assigneeId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    "approverId" TEXT,
    "approvedAt" DATETIME,
    "closedAs" TEXT,
    "closeNote" TEXT,
    "installAppId" TEXT,
    "approvalId" TEXT,
    CONSTRAINT "Ticket_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_installAppId_fkey" FOREIGN KEY ("orgId", "installAppId") REFERENCES "App" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_approvalId_fkey" FOREIGN KEY ("orgId", "approvalId") REFERENCES "Approval" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_requesterId_fkey" FOREIGN KEY ("orgId", "requesterId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_assigneeId_fkey" FOREIGN KEY ("orgId", "assigneeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_approverId_fkey" FOREIGN KEY ("orgId", "approverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Ticket" ("orgId", "approvalId", "approvedAt", "approverId", "assigneeId", "category", "closeNote", "closedAs", "createdAt", "description", "id", "installAppId", "number", "priority", "requesterId", "resolvedAt", "status", "title") SELECT 'acme', "approvalId", "approvedAt", "approverId", "assigneeId", "category", "closeNote", "closedAs", "createdAt", "description", "id", "installAppId", "number", "priority", "requesterId", "resolvedAt", "status", "title" FROM "Ticket";
DROP TABLE "Ticket";
ALTER TABLE "new_Ticket" RENAME TO "Ticket";
CREATE INDEX "Ticket_orgId_requesterId_status_idx" ON "Ticket"("orgId", "requesterId", "status");
CREATE INDEX "Ticket_orgId_status_idx" ON "Ticket"("orgId", "status");
CREATE INDEX "Ticket_orgId_approverId_status_idx" ON "Ticket"("orgId", "approverId", "status");
CREATE UNIQUE INDEX "Ticket_orgId_number_key" ON "Ticket"("orgId", "number");
CREATE UNIQUE INDEX "Ticket_orgId_approvalId_key" ON "Ticket"("orgId", "approvalId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

