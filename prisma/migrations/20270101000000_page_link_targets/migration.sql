-- 깨진 위키링크 화면이 열 때마다 모든 본문을 해석하지 않도록, 저장할 때 [[대상]]과 소제목 id도 적는다. 문서 본문은 바꾸지 않는다.
-- 이미 있는 문서도 새 칸을 채우도록 linksVersion을 비운다. 서버가 켜질 때 채운다(src/instrumentation.ts).
-- UPDATE로 비우면 모든 문서의 검색 인덱스를 다시 써서 오래 걸린다. 칸을 지우고 다시 만들면 바로 끝난다. "Page_links_missing_idx"도 함께 지워진다.
ALTER TABLE "Page" DROP COLUMN "linksVersion";
ALTER TABLE "Page" ADD COLUMN "linksVersion" INTEGER, ADD COLUMN "linkTargets" TEXT[], ADD COLUMN "sectionIds" TEXT[];
CREATE INDEX "Page_links_missing_idx" ON "Page"("id") WHERE "linksVersion" IS NULL OR "linksVersion" <> "version";
