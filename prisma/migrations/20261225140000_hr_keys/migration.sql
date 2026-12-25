-- One HR key per company, and a record of every event HR sent.

-- CreateTable
CREATE TABLE "HrKey" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "keyHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrKey_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "HrKey_orgId_createdById_fkey" FOREIGN KEY ("orgId", "createdById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HrEvent" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HrEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "HrKey_orgId_key" ON "HrKey"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "HrKey_keyHash_key" ON "HrKey"("keyHash");

-- CreateIndex
CREATE INDEX "HrEvent_orgId_createdAt_idx" ON "HrEvent"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrEvent_orgId_eventId_key" ON "HrEvent"("orgId", "eventId");

