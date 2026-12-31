-- 첨부파일 탭이 열 때마다 본문을 해석하지 않도록, 저장할 때 본문이 쓰는 첨부파일도 적는다. 문서 본문은 바꾸지 않는다.
-- 이미 있는 문서도 새 칸을 채우도록 linksVersion을 비운다. 20270101000000_page_link_targets와 같은 방법이고 까닭도 거기에 있다.
ALTER TABLE "Page" DROP COLUMN "linksVersion";
ALTER TABLE "Page" ADD COLUMN "linksVersion" INTEGER, ADD COLUMN "attachmentRefs" TEXT[];
CREATE INDEX "Page_links_missing_idx" ON "Page"("id") WHERE "linksVersion" IS NULL OR "linksVersion" <> "version";
