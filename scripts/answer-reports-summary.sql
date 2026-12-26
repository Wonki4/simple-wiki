-- 틀린 답·못 찾은 질문 기록의 스페이스별 집계. 질문, 답, 사람 이름은 내보내지 않는다.
--   docker compose exec -T postgres psql -U wiki -d wiki < scripts/answer-reports-summary.sql
-- 내용을 지운 기록은 세지 않는다. 지워진 스페이스의 기록은 스페이스와 함께 지워져 없다.
-- done_after_edit: 처리한 사람이 기록이 남은 뒤부터 처리할 때까지 그 스페이스의 문서를 저장한 기록의 수.
--   그 기록 때문에 고친 것인지는 가려내지 못한다. 어림으로만 쓴다.
SELECT
  COALESCE(s.key, '(스페이스 모름)') AS space_key,
  count(*)::int AS total,
  (count(*) FILTER (WHERE r.kind = 'wrong'))::int AS wrong,
  (count(*) FILTER (WHERE r.kind = 'not_found'))::int AS not_found,
  count(DISTINCT r."askerId")::int AS askers,
  (count(*) FILTER (WHERE r.status = 'done'))::int AS done,
  (count(*) FILTER (WHERE r.status = 'done' AND EXISTS (
    SELECT 1 FROM "PageRevision" v JOIN "Page" p ON p.id = v."pageId"
    WHERE p."spaceId" = r."spaceId" AND v."authorId" = r."handledById"
      AND v."createdAt" BETWEEN r."createdAt" AND r."handledAt"
  )))::int AS done_after_edit
FROM "AnswerReport" r LEFT JOIN "Space" s ON s.id = r."spaceId"
WHERE r."clearedAt" IS NULL
GROUP BY s.key
ORDER BY total DESC, space_key;
