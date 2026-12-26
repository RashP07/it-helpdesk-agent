-- Stage 5: start and end dates, a time zone per company, emails, jobs the app runs by itself, and reminders.
-- AlterTable
ALTER TABLE "Employee" ADD COLUMN "endsOn" DATETIME;
ALTER TABLE "Employee" ADD COLUMN "startsOn" DATETIME;

-- CreateTable
CREATE TABLE "Email" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentTo" TEXT,
    "sentAt" DATETIME,
    "problem" TEXT,
    "askedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Email_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Email_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Email_orgId_askedById_fkey" FOREIGN KEY ("orgId", "askedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Job" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "nextRunAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "runningUntil" DATETIME,
    "lastRunAt" DATETIME,
    "problem" TEXT,
    CONSTRAINT "Job_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Reminder" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "lastAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Reminder_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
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
    CONSTRAINT "CompanySetup_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CompanySetup_orgId_backupApproverId_fkey" FOREIGN KEY ("orgId", "backupApproverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_CompanySetup" ("backupApproverId", "id", "orgId", "skipped") SELECT "backupApproverId", "id", "orgId", "skipped" FROM "CompanySetup";
DROP TABLE "CompanySetup";
ALTER TABLE "new_CompanySetup" RENAME TO "CompanySetup";
CREATE UNIQUE INDEX "CompanySetup_orgId_key" ON "CompanySetup"("orgId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Email_orgId_status_nextTryAt_idx" ON "Email"("orgId", "status", "nextTryAt");

-- CreateIndex
CREATE INDEX "Email_orgId_employeeId_kind_idx" ON "Email"("orgId", "employeeId", "kind");

-- CreateIndex
CREATE INDEX "Email_orgId_createdAt_idx" ON "Email"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Job_orgId_name_key" ON "Job"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_orgId_key_key" ON "Reminder"("orgId", "key");

