-- Stage 3B, company setup: employee numbers, stand-ins, a backup approver, devices without an owner or
-- dates, answers remembered between uploads, the "to fix" list, and help articles kept as written.
-- CreateTable
CREATE TABLE "CompanySetup" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "backupApproverId" TEXT,
    "skipped" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "CompanySetup_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CompanySetup_orgId_backupApproverId_fkey" FOREIGN KEY ("orgId", "backupApproverId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SavedMatch" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    CONSTRAINT "SavedMatch_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FixItem" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "upload" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "about" TEXT NOT NULL,
    "written" TEXT NOT NULL,
    "problem" TEXT NOT NULL,
    "employeeId" TEXT,
    "deviceId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FixItem_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "FixItem_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FixItem_orgId_deviceId_fkey" FOREIGN KEY ("orgId", "deviceId") REFERENCES "Device" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Article" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "roles" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Article_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Article_orgId_updatedById_fkey" FOREIGN KEY ("orgId", "updatedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Device" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "serial" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "purchasedAt" DATETIME,
    "warrantyEndsAt" DATETIME,
    "ownerId" TEXT,
    CONSTRAINT "Device_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Device_orgId_ownerId_fkey" FOREIGN KEY ("orgId", "ownerId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Device" ("id", "model", "orgId", "ownerId", "purchasedAt", "serial", "type", "warrantyEndsAt") SELECT "id", "model", "orgId", "ownerId", "purchasedAt", "serial", "type", "warrantyEndsAt" FROM "Device";
DROP TABLE "Device";
ALTER TABLE "new_Device" RENAME TO "Device";
CREATE INDEX "Device_orgId_ownerId_idx" ON "Device"("orgId", "ownerId");
CREATE UNIQUE INDEX "Device_orgId_id_key" ON "Device"("orgId", "id");
CREATE UNIQUE INDEX "Device_orgId_serial_key" ON "Device"("orgId", "serial");
CREATE TABLE "new_Employee" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'EMPLOYEE',
    "orgAdmin" BOOLEAN NOT NULL DEFAULT false,
    "location" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "departmentId" TEXT NOT NULL,
    "managerId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "employeeNumber" TEXT,
    "standInId" TEXT,
    "standInFrom" DATETIME,
    "standInUntil" DATETIME,
    CONSTRAINT "Employee_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_departmentId_fkey" FOREIGN KEY ("orgId", "departmentId") REFERENCES "Department" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_managerId_fkey" FOREIGN KEY ("orgId", "managerId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_standInId_fkey" FOREIGN KEY ("orgId", "standInId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Employee" ("active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "orgAdmin", "orgId", "role", "title") SELECT "active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "orgAdmin", "orgId", "role", "title" FROM "Employee";
DROP TABLE "Employee";
ALTER TABLE "new_Employee" RENAME TO "Employee";
CREATE INDEX "Employee_orgId_departmentId_idx" ON "Employee"("orgId", "departmentId");
CREATE INDEX "Employee_orgId_managerId_idx" ON "Employee"("orgId", "managerId");
CREATE INDEX "Employee_orgId_active_name_idx" ON "Employee"("orgId", "active", "name");
CREATE UNIQUE INDEX "Employee_orgId_id_key" ON "Employee"("orgId", "id");
CREATE UNIQUE INDEX "Employee_orgId_email_key" ON "Employee"("orgId", "email");
CREATE UNIQUE INDEX "Employee_orgId_employeeNumber_key" ON "Employee"("orgId", "employeeNumber");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "CompanySetup_orgId_key" ON "CompanySetup"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedMatch_orgId_kind_text_key" ON "SavedMatch"("orgId", "kind", "text");

-- CreateIndex
CREATE INDEX "FixItem_orgId_upload_kind_idx" ON "FixItem"("orgId", "upload", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Article_orgId_slug_key" ON "Article"("orgId", "slug");

