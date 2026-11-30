-- 옛 LLM Wiki 주제 기능 제거. 주제 데이터는 새 위키 페이지로 옮기지 않고 지운다.
-- 자식 테이블(항목·갱신 기록·문서)부터 지우고 주제를 마지막에 지운 뒤 enum을 지운다.
DROP TABLE "WikiTopicItem";
DROP TABLE "WikiTopicUpdate";
DROP TABLE "WikiTopicArticle";
DROP TABLE "WikiTopic";
DROP TYPE "WikiItemKind";
