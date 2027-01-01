-- 3글자 이상 낱말도 2글자 낱말처럼 글자 묶음을 색인해 찾는다. 지금까지 쓴 gin_trgm_ops는 LIKE로만 찾을 수 있고,
-- LIKE는 색인으로 찾은 문서마다 낱말 수만큼 본문을 풀어 다시 확인한다. 흔한 낱말을 찾으면 그 일이 검색 시간의 대부분이었다.
-- COST: wiki_search_bigrams와 같은 까닭이다. 인덱스를 두고 문서를 훑는 계획을 고르지 않게 한다.
CREATE FUNCTION wiki_search_trigrams(value text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE COST 100000 AS $$
DECLARE chars text[] := string_to_array(regexp_replace(value, '\s+', ' ', 'g'), NULL);
BEGIN
  RETURN ARRAY(SELECT DISTINCT a || b || c FROM unnest(chars, chars[2:], chars[3:]) AS triple(a, b, c) WHERE a <> ' ' AND b <> ' ' AND c <> ' ');
END $$;

CREATE INDEX "Page_searchText_trigram_idx" ON "Page" USING GIN (wiki_search_trigrams("searchText")) WITH (fastupdate = off);
ALTER INDEX "Page_searchText_trigram_idx" ALTER COLUMN 1 SET STATISTICS 0;

DROP INDEX "Page_searchText_trgm_idx";
