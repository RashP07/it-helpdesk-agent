-- CreateTable
CREATE TABLE "Feedback" (
    "orgId" TEXT NOT NULL DEFAULT '',
    "id" TEXT NOT NULL PRIMARY KEY,
    "employeeId" TEXT NOT NULL,
    "messageId" TEXT,
    "ticketId" TEXT,
    "vote" TEXT NOT NULL,
    "reason" TEXT,
    "comment" TEXT,
    "votedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT,
    "reply" TEXT,
    "reviewedAt" DATETIME,
    "reviewedById" TEXT,
    CONSTRAINT "Feedback_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Feedback_orgId_employeeId_fkey" FOREIGN KEY ("orgId", "employeeId") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Feedback_orgId_messageId_fkey" FOREIGN KEY ("orgId", "messageId") REFERENCES "Message" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Feedback_orgId_ticketId_fkey" FOREIGN KEY ("orgId", "ticketId") REFERENCES "Ticket" ("orgId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Feedback_orgId_reviewedById_fkey" FOREIGN KEY ("orgId", "reviewedById") REFERENCES "Employee" ("orgId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    -- About an answer or about a ticket, never both or neither.
    CONSTRAINT "Feedback_one_subject" CHECK (("messageId" IS NULL) <> ("ticketId" IS NULL))
);

-- CreateIndex
CREATE INDEX "Feedback_orgId_vote_reviewedAt_votedAt_idx" ON "Feedback"("orgId", "vote", "reviewedAt", "votedAt");
CREATE UNIQUE INDEX "Feedback_orgId_messageId_key" ON "Feedback"("orgId", "messageId");
CREATE UNIQUE INDEX "Feedback_orgId_ticketId_key" ON "Feedback"("orgId", "ticketId");
CREATE UNIQUE INDEX "Message_orgId_id_key" ON "Message"("orgId", "id");
CREATE UNIQUE INDEX "Ticket_orgId_id_key" ON "Ticket"("orgId", "id");
