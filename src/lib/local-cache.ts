// 프로세스 안 캐시. Next 데이터 캐시(unstable_cache) 대신 쓴다. 그쪽은 만료된 항목도 나이와 무관하게
// 한 번은 그대로 돌려주고, 디스크에 남아 재시작 뒤에도 나오며, 태그 무효화는 재시작하면 잊는다.
// 여기서는 만료된 값을 돌려주지 않으므로 다른 레플리카에서 쓴 내용도 TTL 안에 반영된다.
type Entry = { value: Promise<unknown>; expires: number; tags: readonly string[] };

const TTL_MS = 60_000;

// Next는 같은 모듈을 번들(페이지, 라우트 핸들러, 서버 액션)마다 따로 올릴 수 있다. 쓰기 경로의 무효화가
// 읽기 쪽 저장소에 닿도록 저장소는 globalThis에 하나만 둔다.
const holder = globalThis as unknown as { simpleWikiLocalCache?: Map<string, Map<string, Entry>> };
const stores = (holder.simpleWikiLocalCache ??= new Map());

/** 이름별 저장소에서 key의 값을 돌려준다. 없거나 만료됐으면 load로 계산한다. max는 저장소의 항목 수 한도다. */
export function localCache<T>(name: string, max: number) {
  let store = stores.get(name);
  if (!store) stores.set(name, store = new Map());
  const entries = store;
  return (key: string, tags: readonly string[], load: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    entries.delete(key);
    if (hit && hit.expires > Date.now()) {
      entries.set(key, hit); // 최근에 쓴 항목을 뒤로 보낸다
      return hit.value as Promise<T>;
    }
    // 계산이 끝나기 전에 넣어 둔다. 계산 중에 태그가 지워지면 항목이 빠져, 쓰기 전에 읽은 결과가 남지 않는다.
    const entry: Entry = { value: load(), expires: Date.now() + TTL_MS, tags };
    entries.set(key, entry);
    entry.value.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    if (entries.size > max) entries.delete(entries.keys().next().value!);
    return entry.value as Promise<T>;
  };
}

/** 이 프로세스의 모든 저장소에서 tag가 붙은 항목을 버린다. 쓰기 경로에서 부른다. */
export function forgetLocalTag(tag: string): void {
  for (const entries of stores.values()) {
    for (const [key, entry] of entries) if (entry.tags.includes(tag)) entries.delete(key);
  }
}
