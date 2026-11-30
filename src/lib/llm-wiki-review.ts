import { createHash } from "node:crypto";

// Korean has no word boundaries a simple split can rely on, so compare overlapping character pairs.
function pairs(text: string) {
  const found = new Set<string>();
  for (const run of text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...run];
    for (let i = 0; i < chars.length - 1; i++) found.add(chars[i] + chars[i + 1]);
  }
  return found;
}

/**
 * Orders existing topics by how much of the query they cover. Pairs found in most topics (endings such as
 * "합니다") count for little. The score only orders the list: measured on real topics it cannot tell a
 * related topic from an unrelated one, so no topic is dropped and the caller decides.
 */
export function rankWikiTopics<T extends { key: string; title: string; text: string }>(query: string, topics: T[]): T[] {
  const sets = topics.map(topic => ({ topic, pairs: pairs(`${topic.title}\n${topic.text}`) }));
  const seenIn = new Map<string, number>();
  for (const { pairs: own } of sets) for (const pair of own) seenIn.set(pair, (seenIn.get(pair) ?? 0) + 1);
  const weight = (pair: string) => Math.log((sets.length + 1) / ((seenIn.get(pair) ?? 0) + 0.5));
  const wanted = [...pairs(query)].map(pair => [pair, weight(pair)] as const);
  return sets
    .map(({ topic, pairs: own }) => ({ topic, score: wanted.reduce((sum, [pair, w]) => (own.has(pair) ? sum + w : sum), 0) }))
    .sort((a, b) => b.score - a.score || (a.topic.key < b.topic.key ? -1 : a.topic.key > b.topic.key ? 1 : 0))
    .map(({ topic }) => topic);
}

/** Names the set of topics a caller was shown. A new topic is accepted only with the token for the current set. */
export function wikiTopicsToken(spaceId: string, keys: string[]) {
  return createHash("sha256").update(JSON.stringify([spaceId, [...keys].sort()])).digest("hex").slice(0, 16);
}
