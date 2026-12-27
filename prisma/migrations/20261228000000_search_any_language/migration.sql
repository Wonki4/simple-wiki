-- 검색용으로 접은 글: 소문자, 악센트 없음, 전각·반각 통일. src/lib/search-terms.ts의 foldText와 같은 규칙이다.
-- U+0300~U+036F만 뗀다. 일본어 탁점(U+3099)이나 힌디어·아랍어 부호를 떼면 다른 말이 된다.
CREATE FUNCTION wiki_search_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN translate(normalize(regexp_replace(normalize(lower(value), NFKD), '[\u0300-\u036f]', '', 'g'), NFKC), 'đøłς', 'dolσ');

-- 제목과 본문을 접어 저장한다. 표를 다시 쓰므로 문서가 많으면 그동안 저장과 읽기가 기다린다.
ALTER TABLE "Page" ADD COLUMN "searchText" text
  GENERATED ALWAYS AS (wiki_search_text("title") || E'\n' || wiki_search_text("content")) STORED;
