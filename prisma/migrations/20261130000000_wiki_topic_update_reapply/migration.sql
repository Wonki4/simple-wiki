-- A source may apply the same patch to a topic more than once (change an item, then restore it).
-- Retries are matched by the topic version they produced, which the primary key already covers.
DROP INDEX "WikiTopicUpdate_topicId_revisionId_digest_key";
