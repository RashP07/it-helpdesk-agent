-- Sign-in accounts, invites, offices and company admins.
-- Edited by hand: the two INSERT/UPDATE statements at the end carry existing companies over.

-- CreateTable
CREATE TABLE "Office" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    PRIMARY KEY ("orgId", "id"),
    CONSTRAINT "Office_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Account" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Account_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Account_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Invite" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    CONSTRAINT "Invite_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invite_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invite_orgId_createdById_fkey" FOREIGN KEY ("orgId", "createdById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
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
    CONSTRAINT "Employee_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_departmentId_fkey" FOREIGN KEY ("orgId", "departmentId") REFERENCES "Department" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Employee_orgId_managerId_fkey" FOREIGN KEY ("orgId", "managerId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Employee" ("active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "orgId", "role", "title") SELECT "active", "createdAt", "departmentId", "email", "id", "location", "managerId", "name", "orgId", "role", "title" FROM "Employee";
DROP TABLE "Employee";
ALTER TABLE "new_Employee" RENAME TO "Employee";
CREATE INDEX "Employee_orgId_departmentId_idx" ON "Employee"("orgId", "departmentId");
CREATE INDEX "Employee_orgId_managerId_idx" ON "Employee"("orgId", "managerId");
CREATE UNIQUE INDEX "Employee_orgId_id_key" ON "Employee"("orgId", "id");
CREATE UNIQUE INDEX "Employee_orgId_email_key" ON "Employee"("orgId", "email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Office_orgId_name_key" ON "Office"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Account_issuer_subject_key" ON "Account"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "Account_orgId_employeeId_key" ON "Account"("orgId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "Invite_tokenHash_key" ON "Invite"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "Invite_orgId_employeeId_key" ON "Invite"("orgId", "employeeId");


-- Existing companies keep the three offices that used to be fixed in the code...
INSERT INTO "Office" ("orgId", "id", "name")
SELECT o."id", x."id", x."name" FROM "Organization" o
CROSS JOIN (SELECT 'BANGALORE' AS "id", 'Bangalore' AS "name" UNION ALL SELECT 'LONDON', 'London' UNION ALL SELECT 'NEW_YORK', 'New York') x;

-- ...and get their first company admin: the longest-serving active IT admin.
UPDATE "Employee" SET "orgAdmin" = true WHERE "id" IN (
  SELECT (SELECT e."id" FROM "Employee" e WHERE e."orgId" = o."id" AND e."role" = 'IT_ADMIN' AND e."active" = true ORDER BY e."createdAt", e."id" LIMIT 1) FROM "Organization" o
);
