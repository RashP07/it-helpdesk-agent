-- What each audit row is about, why it was decided, and a seal that shows later changes. Rows from before stay as they are.
ALTER TABLE "AuditLog" ADD COLUMN "seq" INTEGER;
ALTER TABLE "AuditLog" ADD COLUMN "subjectId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "requestId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "ticketId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "rule" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "conversationId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "model" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "promptVersion" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "sealKey" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "seal" TEXT;

-- CreateTable
CREATE TABLE "AuditHead" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "before" INTEGER NOT NULL DEFAULT 0,
    "sealKey" TEXT,
    "seal" TEXT,
    "checkedAt" DATETIME,
    "result" TEXT,
    CONSTRAINT "AuditHead_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "AuditHead_orgId_key" ON "AuditHead"("orgId");
CREATE UNIQUE INDEX "AuditLog_orgId_seq_key" ON "AuditLog"("orgId", "seq");
CREATE INDEX "AuditLog_orgId_subjectId_createdAt_idx" ON "AuditLog"("orgId", "subjectId", "createdAt");
CREATE INDEX "AuditLog_orgId_requestId_idx" ON "AuditLog"("orgId", "requestId");
CREATE INDEX "AuditLog_orgId_ticketId_idx" ON "AuditLog"("orgId", "ticketId");
