-- AlterTable
ALTER TABLE "Message" ADD COLUMN "button" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Fix" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "conversationId" TEXT,
    "problem" TEXT NOT NULL,
    "details" TEXT,
    "category" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "article" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "checks" TEXT NOT NULL,
    "results" TEXT NOT NULL DEFAULT '',
    "at" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "ticketId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Fix_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Fix_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Fix_orgId_conversationId_fkey" FOREIGN KEY ("orgId", "conversationId") REFERENCES "Conversation" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Fix_orgId_ticketId_fkey" FOREIGN KEY ("orgId", "ticketId") REFERENCES "Ticket" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Fix_orgId_employeeId_conversationId_status_idx" ON "Fix"("orgId", "employeeId", "conversationId", "status");

-- CreateIndex
CREATE INDEX "Fix_orgId_createdAt_idx" ON "Fix"("orgId", "createdAt");
