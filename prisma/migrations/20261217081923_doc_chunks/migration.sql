-- CreateTable
CREATE TABLE "DocChunk" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "docSlug" TEXT NOT NULL,
    "docTitle" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "roles" TEXT NOT NULL,
    "embedding" BLOB NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "DocChunk_docSlug_idx" ON "DocChunk"("docSlug");
