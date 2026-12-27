-- fastupdate = off: 저장한 글을 대기 목록에 모으지 않고 인덱스에 바로 넣는다. 목록이 쌓이면 PostgreSQL이
-- 인덱스 대신 모든 문서를 훑는 계획을 골라, 저장이 있을 때마다 검색이 수백 배 느려진다.

-- 3글자 이상 낱말은 trigram 인덱스로 찾는다.
CREATE INDEX "Page_searchText_trgm_idx" ON "Page" USING GIN ("searchText" gin_trgm_ops) WITH (fastupdate = off);

-- 배포, 설정, v2 같은 2글자 낱말은 trigram으로 거를 수 없어, 붙어 있는 두 글자씩을 따로 색인한다.
-- COST: 문서마다 이 함수를 계산하면 수 ms가 든다. 인덱스를 두고 문서를 훑는 계획을 고르지 않게 한다.
CREATE FUNCTION wiki_search_bigrams(value text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE COST 100000 AS $$
DECLARE chars text[] := string_to_array(regexp_replace(value, '\s+', ' ', 'g'), NULL);
BEGIN
  RETURN ARRAY(SELECT DISTINCT a || b FROM unnest(chars, chars[2:]) AS pair(a, b) WHERE a <> ' ' AND b <> ' ');
END $$;

CREATE INDEX "Page_searchText_bigram_idx" ON "Page" USING GIN (wiki_search_bigrams("searchText")) WITH (fastupdate = off);
-- 통계를 내지 않는다. ANALYZE가 표본 문서마다 위 함수를 다시 계산하는 것을 막는다.
ALTER INDEX "Page_searchText_bigram_idx" ALTER COLUMN 1 SET STATISTICS 0;
