import { prisma } from "./db";
import { staleWikiArticle, validWikiKey, visibleWikiArticle } from "./llm-wiki-input";

const MAX_SEARCH_WORDS = 8;

export async function listWikiTopics(spaceId: string, { q = "", sourceSlug, offset = 0, limit = 30 }:
  { q?: string; sourceSlug?: string; offset?: number; limit?: number } = {}) {
  const visible = { revision: { page: { spaceId, deletedAt: null } } };
  const matchingSource = sourceSlug ? { revision: { page: { spaceId, slug: sourceSlug, deletedAt: null } } } : visible;
  // Every word has to appear in the topic, whether in its title, its key or one of its readable items.
  const words = q.trim().normalize("NFC").split(/\s+/u).filter(Boolean).slice(0, MAX_SEARCH_WORDS)
    .map(word => ({ contains: word.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const }));
  const rows = await prisma.wikiTopic.findMany({
    where: { spaceId, items: { some: matchingSource }, AND: words.map(word => ({ OR: [
      { title: word }, { key: word }, { items: { some: { ...visible, text: word } } },
    ] })) },
    orderBy: [{ updatedAt: "desc" }, { key: "asc" }], skip: offset, take: limit + 1,
    select: { key: true, title: true, version: true, updatedAt: true, _count: { select: { items: { where: visible } } } },
  });
  return {
    topics: rows.slice(0, limit).map(({ updatedAt, _count, ...topic }) => ({
      ...topic, updatedAt: updatedAt.toISOString(), itemCount: _count.items,
    })),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

export async function getWikiTopic(spaceId: string, rawKey: string) {
  const key = validWikiKey(rawKey);
  if (!key) return null;
  const readable = { revision: { page: { spaceId, deletedAt: null } } };
  return prisma.$transaction(async tx => {
    const topic = await tx.wikiTopic.findUnique({
      where: { spaceId_key: { spaceId, key } },
      select: {
        id: true, key: true, title: true, version: true, updatedAt: true,
        article: { select: { version: true, topicVersion: true, sections: true } },
        items: { where: readable, orderBy: { key: "asc" }, select: {
          key: true, kind: true, text: true, evidence: true, revisionId: true,
          revision: { select: { pageId: true, version: true, title: true, page: { select: { slug: true } } } },
        } },
      },
    });
    if (!topic || !topic.items.length) return null;
    const keys = topic.items.map(item => item.key);
    const article = visibleWikiArticle(topic.version, keys, topic.article);
    const previous = article ? null : staleWikiArticle(topic.version, keys, topic.article);
    let staleArticle: (NonNullable<typeof previous> & { changedKeys: string[] }) | null = null;
    if (previous) {
      // The earlier draft may paraphrase any source that shaped the topic up to its version, including
      // one whose item key another document has since taken over. Each topic version records one source.
      const sources = await tx.wikiTopicUpdate.count({
        where: { topicId: topic.id, version: { lte: previous.topicVersion }, ...readable },
      });
      if (sources === previous.topicVersion) {
        const later = await tx.wikiTopicUpdate.findMany({
          where: { topicId: topic.id, version: { gt: previous.topicVersion } }, select: { revisionId: true },
        });
        const changed = new Set(later.map(update => update.revisionId));
        staleArticle = { ...previous, changedKeys: topic.items.filter(item => changed.has(item.revisionId)).map(item => item.key) };
      }
    }
    return { key: topic.key, title: topic.title, version: topic.version, updatedAt: topic.updatedAt.toISOString(),
      articleVersion: topic.article?.version ?? 0, article, staleArticle,
      items: topic.items.map(({ revision, revisionId: _, evidence, ...item }) => ({
        ...item, source: { pageId: revision.pageId, slug: revision.page.slug, title: revision.title, version: revision.version, evidence },
      })),
    };
  }, { isolationLevel: "RepeatableRead" });
}
