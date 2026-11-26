import { isDeepStrictEqual } from "node:util";
import { JsonInputError } from "./bounded-json";
import { prisma } from "./db";
import { coversWikiArticleItems, validWikiKey, type WikiArticleWriteInput } from "./llm-wiki-input";

export class WikiArticleConflict extends JsonInputError {
  constructor(readonly currentVersion: number, readonly articleVersion: number) {
    super("주제나 본문이 변경되었습니다. 최신 주제를 읽은 뒤 다시 저장하세요.", 409);
  }
}

export async function saveWikiArticle(spaceId: string, rawKey: string, input: WikiArticleWriteInput) {
  const key = validWikiKey(rawKey);
  if (!key) return null;
  return prisma.$transaction(async tx => {
    // Claim patches and article drafts share the same per-topic row lock.
    const [topic] = await tx.$queryRaw<{ id: string; version: number }[]>`
      SELECT id, version FROM "WikiTopic" WHERE "spaceId" = ${spaceId} AND key = ${key} FOR UPDATE
    `;
    if (!topic) return null;
    const items = await tx.wikiTopicItem.findMany({
      where: { topicId: topic.id, revision: { page: { spaceId, deletedAt: null } } }, select: { key: true },
    });
    if (!items.length) return null;
    const previous = await tx.wikiTopicArticle.findUnique({ where: { topicId: topic.id } });
    const articleVersion = previous?.version ?? 0;
    if (topic.version !== input.expectedVersion) throw new WikiArticleConflict(topic.version, articleVersion);
    if (!coversWikiArticleItems(input.sections, items.map(item => item.key))) {
      throw new JsonInputError("현재 열람 가능한 주제의 모든 근거 항목을 인용하고 목록에 없는 항목은 제외하세요.", 422);
    }
    // A retransmitted successful write may still carry its original article version.
    if (previous?.topicVersion === topic.version && isDeepStrictEqual(previous.sections, input.sections) &&
        (input.expectedArticleVersion === articleVersion || input.expectedArticleVersion === articleVersion - 1)) {
      return { version: topic.version, articleVersion };
    }
    if (articleVersion !== input.expectedArticleVersion) throw new WikiArticleConflict(topic.version, articleVersion);
    const draft = { topicVersion: topic.version, version: articleVersion + 1, sections: input.sections };
    await tx.wikiTopicArticle.upsert({
      where: { topicId: topic.id }, create: { topicId: topic.id, ...draft }, update: draft,
    });
    await tx.wikiTopic.update({ where: { id: topic.id }, data: { updatedAt: new Date() } });
    return { version: topic.version, articleVersion: draft.version };
  });
}
