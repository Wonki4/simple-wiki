CREATE TABLE "WikiTopicArticle" (
    "topicId" TEXT NOT NULL REFERENCES "WikiTopic"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "topicVersion" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "sections" JSONB NOT NULL,
    CONSTRAINT "WikiTopicArticle_pkey" PRIMARY KEY ("topicId")
);
