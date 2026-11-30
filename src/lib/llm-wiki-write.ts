import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { JsonInputError } from "./bounded-json";
import type { WikiTopicPatch, WikiWriteInput } from "./llm-wiki-input";
import { rankWikiTopics, wikiTopicsToken } from "./llm-wiki-review";

function byKey(a: { key: string }, b: { key: string }) {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

type Source = { id: string; version: number; createdAt: Date };

export class WikiTopicConflict extends JsonInputError {
  constructor(readonly topicKey: string, readonly currentVersion: number) {
    super(`주제 '${topicKey}'의 현재 버전은 v${currentVersion}입니다. 내용을 다시 확인하세요.`, 409);
  }
}

const MAX_REVIEW_TOPICS = 30;

/** A new topic was sent without proof that the caller has seen the topics the space already has. */
export class WikiTopicReview extends JsonInputError {
  constructor(readonly newTopicKeys: string[], readonly createToken: string,
    readonly existingTopics: { key: string; title: string; itemCount: number }[], readonly omittedTopics: number) {
    super("이 스페이스에는 이미 주제가 있습니다. 주제는 문서 하나가 아니라 여러 문서가 함께 채우는 단위입니다. "
      + "existingTopics(보낸 내용과 가까운 순)에서 이 내용이 속할 주제를 찾아 get_wiki_topic으로 읽고, 그 key와 version으로 항목을 추가하세요. "
      + "맞는 주제가 없을 때만 새 주제에 createToken을 넣어 같은 요청을 다시 보내세요.", 409);
  }
}

// Left alone, a writer names a topic after the one document in front of it and the space fills with
// single-document topics. Word overlap cannot tell whether a new topic repeats an existing one, so the
// writer decides, and the token shows that it decided with the current topic list in hand.
async function reviewNewTopics(tx: Prisma.TransactionClient, spaceId: string, patches: WikiTopicPatch[]) {
  if (!patches.some(patch => patch.expectedVersion === 0)) return;
  const topics = await tx.wikiTopic.findMany({
    where: { spaceId },
    select: { key: true, title: true, items: { where: { revision: { page: { spaceId, deletedAt: null } } }, select: { text: true } } },
  });
  const keys = new Set(topics.map(topic => topic.key));
  const created = patches.filter(patch => patch.expectedVersion === 0 && !keys.has(patch.key));
  const readable = topics.filter(topic => topic.items.length);
  if (!created.length || !readable.length) return;
  const token = wikiTopicsToken(spaceId, readable.map(topic => topic.key));
  if (created.every(patch => patch.createToken === token)) return;

  const sent = created.flatMap(patch => [patch.title, ...patch.changes.flatMap(change => [change.text, change.evidence])]).join("\n");
  const ranked = rankWikiTopics(sent, readable.map(({ key, title, items }) => ({
    key, title, itemCount: items.length, text: items.map(item => item.text).join("\n"),
  })));
  throw new WikiTopicReview(created.map(patch => patch.key), token,
    ranked.slice(0, MAX_REVIEW_TOPICS).map(({ key, title, itemCount }) => ({ key, title, itemCount })),
    Math.max(0, ranked.length - MAX_REVIEW_TOPICS));
}

async function applyPatch(tx: Prisma.TransactionClient, spaceId: string, source: Source,
  latestSourceVersion: number, patch: WikiTopicPatch) {
  const { key, title, expectedVersion } = patch;
  if (expectedVersion === 0) {
    await tx.wikiTopic.createMany({ data: [{ spaceId, key, title }], skipDuplicates: true });
  }
  const [topic] = await tx.$queryRaw<{ id: string; version: number }[]>`
    SELECT id, version FROM "WikiTopic" WHERE "spaceId" = ${spaceId} AND key = ${key} FOR UPDATE
  `;
  if (!topic) throw new WikiTopicConflict(key, 0);

  const changes = [...patch.changes].sort(byKey);
  const digest = createHash("sha256").update(JSON.stringify([title, changes])).digest("hex");
  // A retransmission carries the version its first delivery expected, so it names the update it produced.
  // The same patch sent against a later version is a new edit, such as restoring an earlier wording.
  const produced = await tx.wikiTopicUpdate.findUnique({
    where: { topicId_version: { topicId: topic.id, version: expectedVersion + 1 } }, select: { revisionId: true, digest: true },
  });
  if (produced?.revisionId === source.id && produced.digest === digest) return expectedVersion + 1;
  if (source.version !== latestSourceVersion) {
    throw new JsonInputError(`원문 최신 버전 v${latestSourceVersion}을 다시 읽고 주제를 갱신하세요.`, 409);
  }
  if (expectedVersion !== topic.version) throw new WikiTopicConflict(key, topic.version);

  const touched = { topicId: topic.id, key: { in: changes.map(change => change.key) } };
  const newer = await tx.wikiTopicItem.findFirst({
    where: { ...touched, revision: { createdAt: { gt: source.createdAt } } }, select: { key: true },
  });
  if (newer) throw new JsonInputError(`'${key}/${newer.key}'에 더 최근 원문이 연결되어 있습니다. 근거를 다시 확인하세요.`, 409);

  const version = topic.version + 1;
  await tx.wikiTopicItem.deleteMany({ where: touched });
  await tx.wikiTopicItem.createMany({ data: changes.map(change => ({ ...change, topicId: topic.id, revisionId: source.id })) });
  await tx.wikiTopic.update({ where: { id: topic.id }, data: { title, version } });
  await tx.wikiTopicUpdate.create({ data: { topicId: topic.id, version, revisionId: source.id, digest } });
  return version;
}

export async function saveWikiTopics(spaceId: string, slug: string, { pageId, version, topics }: WikiWriteInput) {
  return prisma.$transaction(async tx => {
    const [page] = await tx.$queryRaw<{ id: string; version: number }[]>`
      SELECT id, version FROM "Page" WHERE "spaceId" = ${spaceId} AND slug = ${slug} AND "deletedAt" IS NULL FOR UPDATE
    `;
    if (!page) return null;
    if (pageId !== undefined && page.id !== pageId) throw new JsonInputError("원문 주소가 다른 문서를 가리킵니다. 저장한 문서를 다시 확인하세요.", 409);
    const revision = await tx.pageRevision.findUnique({
      where: { pageId_version: { pageId: page.id, version } },
      select: { id: true, version: true, content: true, createdAt: true },
    });
    if (!revision) return null;
    await reviewNewTopics(tx, spaceId, topics);
    const versions = new Map<string, number>();
    // Take topic locks in the same order for requests from different source documents.
    for (const patch of [...topics].sort(byKey)) {
      for (const change of patch.changes) {
        if (!revision.content.includes(change.evidence)) throw new JsonInputError(`'${patch.key}/${change.key}'의 근거 문장이 해당 버전의 원문과 일치하지 않습니다.`);
      }
      versions.set(patch.key, await applyPatch(tx, spaceId, revision, page.version, patch));
    }
    return { version, topics: topics.map(({ key }) => ({ key, version: versions.get(key)! })) };
  }, { timeout: 15000 });
}

/**
 * Removes a topic with its items, update log and article. Source documents are untouched, so the topic
 * can be rebuilt from them. Returns null when no topic has the key.
 */
export async function deleteWikiTopic(spaceId: string, key: string, expectedVersion: number) {
  return prisma.$transaction(async tx => {
    const [topic] = await tx.$queryRaw<{ id: string; version: number }[]>`
      SELECT id, version FROM "WikiTopic" WHERE "spaceId" = ${spaceId} AND key = ${key} FOR UPDATE
    `;
    if (!topic) return null;
    // A topic that changed after it was read may now hold something worth keeping.
    if (topic.version !== expectedVersion) throw new WikiTopicConflict(key, topic.version);
    await tx.wikiTopic.delete({ where: { id: topic.id } });
    return { key, version: topic.version };
  });
}
