-- AlterTable
ALTER TABLE "Office" ADD COLUMN "timeZone" TEXT;

-- CreateTable
CREATE TABLE "Holiday" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "day" DATETIME NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "Holiday_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_CompanySetup" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "backupApproverId" TEXT,
    "skipped" TEXT NOT NULL DEFAULT '',
    "timeZone" TEXT NOT NULL DEFAULT 'UTC',
    "workDays" TEXT NOT NULL DEFAULT '1,2,3,4,5',
    "workFrom" INTEGER NOT NULL DEFAULT 540,
    "workUntil" INTEGER NOT NULL DEFAULT 1020,
    "hoursUrgent" INTEGER DEFAULT 4,
    "hoursHigh" INTEGER DEFAULT 8,
    "hoursMedium" INTEGER DEFAULT 24,
    "hoursLow" INTEGER DEFAULT 40,
    "urgentAllHours" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "CompanySetup_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CompanySetup_orgId_backupApproverId_fkey" FOREIGN KEY ("orgId", "backupApproverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_CompanySetup" ("backupApproverId", "id", "orgId", "skipped", "timeZone") SELECT "backupApproverId", "id", "orgId", "skipped", "timeZone" FROM "CompanySetup";
DROP TABLE "CompanySetup";
ALTER TABLE "new_CompanySetup" RENAME TO "CompanySetup";
CREATE UNIQUE INDEX "CompanySetup_orgId_key" ON "CompanySetup"("orgId");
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
    "clockFrom" DATETIME,
    "pausedAt" DATETIME,
    "pauseNote" TEXT,
    "pausedMins" INTEGER NOT NULL DEFAULT 0,
    "pausedAll" INTEGER NOT NULL DEFAULT 0,
    "neededBy" DATETIME,
    "dueAt" DATETIME,
    "warnAt" DATETIME,
    CONSTRAINT "Ticket_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_installAppId_fkey" FOREIGN KEY ("orgId", "installAppId") REFERENCES "App" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_approvalId_fkey" FOREIGN KEY ("orgId", "approvalId") REFERENCES "Approval" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_requesterId_fkey" FOREIGN KEY ("orgId", "requesterId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_assigneeId_fkey" FOREIGN KEY ("orgId", "assigneeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_orgId_approverId_fkey" FOREIGN KEY ("orgId", "approverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Ticket" ("approvalId", "approvedAt", "approverId", "assigneeId", "category", "closeNote", "closedAs", "createdAt", "description", "id", "installAppId", "number", "orgId", "priority", "requesterId", "resolvedAt", "status", "title") SELECT "approvalId", "approvedAt", "approverId", "assigneeId", "category", "closeNote", "closedAs", "createdAt", "description", "id", "installAppId", "number", "orgId", "priority", "requesterId", "resolvedAt", "status", "title" FROM "Ticket";
DROP TABLE "Ticket";
ALTER TABLE "new_Ticket" RENAME TO "Ticket";
CREATE INDEX "Ticket_orgId_requesterId_status_idx" ON "Ticket"("orgId", "requesterId", "status");
CREATE INDEX "Ticket_orgId_status_idx" ON "Ticket"("orgId", "status");
CREATE INDEX "Ticket_orgId_approverId_status_idx" ON "Ticket"("orgId", "approverId", "status");
CREATE INDEX "Ticket_orgId_status_dueAt_idx" ON "Ticket"("orgId", "status", "dueAt");
CREATE UNIQUE INDEX "Ticket_orgId_number_key" ON "Ticket"("orgId", "number");
CREATE UNIQUE INDEX "Ticket_orgId_approvalId_key" ON "Ticket"("orgId", "approvalId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Holiday_orgId_day_key" ON "Holiday"("orgId", "day");

