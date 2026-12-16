-- CreateTable
CREATE TABLE "EvalRun" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "clientRunId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "judgeModel" TEXT NOT NULL,
    "arms" TEXT NOT NULL,
    "questionCount" INTEGER NOT NULL,
    "questionSha256" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "done" INTEGER NOT NULL DEFAULT 0,
    "focusArm" TEXT,
    "focusLabel" TEXT,
    "accuracyK" INTEGER,
    "accuracyN" INTEGER,
    "accuracyText" TEXT,
    "fabricated" INTEGER,
    "wrongTotal" INTEGER,
    "promptTokens" BIGINT,
    "completionTokens" BIGINT,
    "failure" TEXT,
    "summary" JSONB,
    "board" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "heartbeatAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvalWrongAnswer" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "qid" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "arm" TEXT NOT NULL,
    "armLabel" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "verdictLabel" TEXT NOT NULL,
    "cause" TEXT,
    "causeLabel" TEXT,
    "answer" TEXT,

    CONSTRAINT "EvalWrongAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EvalRun_clientKey_key" ON "EvalRun"("clientKey");

-- CreateIndex
CREATE INDEX "EvalRun_spaceId_startedAt_idx" ON "EvalRun"("spaceId", "startedAt");

-- CreateIndex
CREATE INDEX "EvalRun_spaceId_model_startedAt_idx" ON "EvalRun"("spaceId", "model", "startedAt");

-- CreateIndex
CREATE INDEX "EvalWrongAnswer_runId_position_idx" ON "EvalWrongAnswer"("runId", "position");

-- AddForeignKey
ALTER TABLE "EvalRun" ADD CONSTRAINT "EvalRun_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalWrongAnswer" ADD CONSTRAINT "EvalWrongAnswer_runId_fkey" FOREIGN KEY ("runId") REFERENCES "EvalRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

