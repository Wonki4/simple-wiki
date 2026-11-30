-- CreateEnum
CREATE TYPE "PageKind" AS ENUM ('document', 'wiki');

-- CreateEnum
CREATE TYPE "WikiRole" AS ENUM ('overview', 'rules');

-- AlterTable
ALTER TABLE "Page" ADD COLUMN     "kind" "PageKind" NOT NULL DEFAULT 'document',
ADD COLUMN     "wikiRole" "WikiRole";

-- CreateTable
CREATE TABLE "WikiPageSource" (
    "wikiPageId" TEXT NOT NULL,
    "sourcePageId" TEXT NOT NULL,
    "sourceVersion" INTEGER NOT NULL,

    CONSTRAINT "WikiPageSource_pkey" PRIMARY KEY ("wikiPageId","sourcePageId")
);

-- CreateTable
CREATE TABLE "WikiSourceReview" (
    "pageId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WikiSourceReview_pkey" PRIMARY KEY ("pageId")
);

-- CreateIndex
CREATE INDEX "WikiPageSource_sourcePageId_idx" ON "WikiPageSource"("sourcePageId");

-- CreateIndex
CREATE INDEX "Page_spaceId_kind_deletedAt_idx" ON "Page"("spaceId", "kind", "deletedAt");

-- AddForeignKey
ALTER TABLE "WikiPageSource" ADD CONSTRAINT "WikiPageSource_wikiPageId_fkey" FOREIGN KEY ("wikiPageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WikiPageSource" ADD CONSTRAINT "WikiPageSource_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WikiSourceReview" ADD CONSTRAINT "WikiSourceReview_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "Page"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 스페이스당 역할별(개요·작성 규칙) 휴지통 밖에 하나. Prisma가 표현하지 못하는 부분 유니크 인덱스
CREATE UNIQUE INDEX "Page_spaceId_wikiRole_live_key" ON "Page" ("spaceId", "wikiRole")
  WHERE "deletedAt" IS NULL AND "wikiRole" IS NOT NULL;
