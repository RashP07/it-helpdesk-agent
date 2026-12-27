-- CreateTable
CREATE TABLE "LoginCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "emailHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "networkHash" TEXT,
    "known" BOOLEAN NOT NULL DEFAULT false,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "LoginCode_emailHash_createdAt_idx" ON "LoginCode"("emailHash", "createdAt");

-- CreateIndex
CREATE INDEX "LoginCode_createdAt_idx" ON "LoginCode"("createdAt");

-- CreateIndex
CREATE INDEX "Employee_email_idx" ON "Employee"("email");

-- AlterTable
ALTER TABLE "Email" ADD COLUMN "sendTo" TEXT;

-- Test accounts from development become email sign-ins. The row alone lets nobody in: a code does.
UPDATE "Account" SET "issuer" = 'email', "subject" = "employeeId" WHERE "issuer" = 'local-test';
