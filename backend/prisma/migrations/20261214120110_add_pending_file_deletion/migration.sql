-- CreateTable
CREATE TABLE "PendingFileDeletion" (
    "id" TEXT NOT NULL,
    "objectPath" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingFileDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PendingFileDeletion_createdAt_idx" ON "PendingFileDeletion"("createdAt");
