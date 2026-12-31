-- 문서를 열 때 모든 본문을 뒤지지 않도록, 저장할 때 링크를 모두 PageLink에 적는다. 문서 본문은 바꾸지 않는다.
-- 이미 있는 문서의 링크는 서버가 켜질 때 채운다(src/instrumentation.ts).
ALTER TABLE "Page" ADD COLUMN "linksVersion" INTEGER;
ALTER TABLE "PageLink" ADD COLUMN "address" TEXT, ADD COLUMN "unlessName" TEXT;

-- 같은 이름으로 가는 링크라도 unlessName이나 address가 다르면 따로 적는다.
DROP INDEX "PageLink_fromPageId_toSpaceId_toSlug_key";
CREATE INDEX "PageLink_fromPageId_idx" ON "PageLink"("fromPageId");

-- 링크를 아직 적지 않은 문서만 담는다. 다 채우고 나면 비어 있어, 남은 문서가 있는지 바로 알 수 있다.
CREATE INDEX "Page_links_missing_idx" ON "Page"("id") WHERE "linksVersion" IS NULL OR "linksVersion" <> "version";
