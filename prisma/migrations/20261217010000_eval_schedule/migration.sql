-- AlterTable
ALTER TABLE "EvalRun" ADD COLUMN     "questionSetId" TEXT,
ADD COLUMN     "questionSetVersion" INTEGER;

-- CreateTable
CREATE TABLE "EvalSettings" (
    "id" TEXT NOT NULL,
    "autoRun" BOOLEAN NOT NULL DEFAULT false,
    "windowStart" TEXT NOT NULL DEFAULT '22:00',
    "windowEnd" TEXT NOT NULL DEFAULT '06:00',
    "weekdays" INTEGER[] DEFAULT ARRAY[0, 1, 2, 3, 4, 5, 6]::INTEGER[],
    "models" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "judgeModel" TEXT,
    "concurrency" INTEGER NOT NULL DEFAULT 4,
    "runnerSeenAt" TIMESTAMP(3),

    CONSTRAINT "EvalSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvalSpaceSchedule" (
    "spaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "cadence" TEXT NOT NULL DEFAULT 'daily',
    "weekday" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvalSpaceSchedule_pkey" PRIMARY KEY ("spaceId")
);

-- CreateTable
CREATE TABLE "EvalQuestionSet" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "questionCount" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvalQuestionSet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EvalQuestionSet_spaceId_version_key" ON "EvalQuestionSet"("spaceId", "version");

-- CreateIndex
CREATE INDEX "EvalRun_trigger_status_idx" ON "EvalRun"("trigger", "status");

-- AddForeignKey
ALTER TABLE "EvalRun" ADD CONSTRAINT "EvalRun_questionSetId_fkey" FOREIGN KEY ("questionSetId") REFERENCES "EvalQuestionSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalSpaceSchedule" ADD CONSTRAINT "EvalSpaceSchedule_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalQuestionSet" ADD CONSTRAINT "EvalQuestionSet_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

