-- CreateEnum
CREATE TYPE "AnswerReportKind" AS ENUM ('wrong', 'not_found');

-- CreateEnum
CREATE TYPE "AnswerReportStatus" AS ENUM ('open', 'done');

-- CreateTable
CREATE TABLE "AnswerReport" (
    "id" TEXT NOT NULL,
    "kind" "AnswerReportKind" NOT NULL,
    "spaceId" TEXT,
    "askerId" TEXT,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "correction" TEXT,
    "readSpaceIds" TEXT[],
    "fingerprint" TEXT NOT NULL,
    "status" "AnswerReportStatus" NOT NULL DEFAULT 'open',
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "clearedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerReportDocument" (
    "reportId" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,

    CONSTRAINT "AnswerReportDocument_pkey" PRIMARY KEY ("reportId","pageId","version")
);

-- CreateIndex
CREATE INDEX "AnswerReport_spaceId_status_createdAt_idx" ON "AnswerReport"("spaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "AnswerReport_askerId_createdAt_idx" ON "AnswerReport"("askerId", "createdAt");

-- CreateIndex
CREATE INDEX "AnswerReportDocument_pageId_idx" ON "AnswerReportDocument"("pageId");

-- AddForeignKey
ALTER TABLE "AnswerReport" ADD CONSTRAINT "AnswerReport_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerReport" ADD CONSTRAINT "AnswerReport_askerId_fkey" FOREIGN KEY ("askerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerReport" ADD CONSTRAINT "AnswerReport_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerReportDocument" ADD CONSTRAINT "AnswerReportDocument_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "AnswerReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerReportDocument" ADD CONSTRAINT "AnswerReportDocument_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

