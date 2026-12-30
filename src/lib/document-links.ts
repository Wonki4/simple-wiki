import { createHash } from "node:crypto";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import { visit } from "unist-util-visit";
import { decodeString } from "./markdown-text";
import { slugify } from "./slug";
import { resolveWikiLink, splitWikiTarget, walkWikiLinks, wikiLinkPattern, type WikiLink, type WikiLinkOptions } from "./wiki-links";

const parser = unified().use(remarkParse).use(remarkGfm);
const toHtml = unified().use(remarkRehype);

export function documentUrl(spaceKey: string, slug: string) {
  return new URL(`/s/${spaceKey}/${encodeURIComponent(slug)}`, process.env.AUTH_URL ?? "http://localhost:3000");
}

/**
 * slug 문서로 가는 링크가 있을 수 있는 본문인지 글자만 보고 가리는 함수를 만든다. names는 그 문서로 이어지는 이름들이다.
 * 마크다운 해석은 느리고 그동안 서버가 다른 요청을 받지 못하므로, 링크가 있을 수 없는 본문을 먼저 거른다.
 * 있을 수 있다고 한 본문에 정말 링크가 있는지는 linkedPageSlugs로 확인한다.
 */
export function linkFinder(slug: string, names: ReadonlySet<string>) {
  // 주소의 한 마디가 slug와 같은 곳: '/' 다음이거나, 상대 주소로 적은 링크 대상의 맨 앞이다.
  const escaped = slug.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const address = new RegExp(`(?:/|\\][(:][\\s<>]*)${escaped}(?![\\p{L}\\p{N}-])`, "u");
  return (content: string) => {
    const text = decodeString(content);
    for (const [, target] of text.matchAll(wikiLinkPattern)) {
      if (names.has(slugify(splitWikiTarget(target.trim()).name)) || names.has(slugify(target))) return true;
    }
    return address.test(text.replace(/(?:%[\da-f]{2})+/gi, encoded => {
      try { return decodeURIComponent(encoded); } catch { return encoded; }
    }));
  };
}

type DocumentLink = { href: string } | { wiki: WikiLink };

// 화면에 링크로 나오는 것을 적힌 그대로 모은다. 문서 이름으로 푸는 일은 이름이 바뀔 수 있어 읽을 때마다 한다.
function readLinks(content: string): DocumentLink[] {
  const tree = parser.parse(content);
  const wiki: WikiLink[] = [];
  walkWikiLinks(tree, link => ({
    type: "link", url: "", data: { hProperties: { wikiLink: wiki.push(link) - 1 } }, children: [],
  }), content);
  const links: DocumentLink[] = [];
  visit(toHtml.runSync(tree), "element", ({ tagName, properties: { href, wikiLink } }) => {
    if (tagName !== "a") return;
    if (typeof wikiLink === "number") links.push({ wiki: wiki[wikiLink] });
    else if (typeof href === "string") links.push({ href });
  });
  return links;
}

// 본문마다 한 번만 해석한다. 본문의 해시가 열쇠라 내용이 바뀌면 새로 해석하고, 오래 안 쓴 것부터 버린다.
const MAX_REMEMBERED = 5000;
const remembered = new Map<string, DocumentLink[]>();
function linksOf(content: string) {
  const key = createHash("sha256").update(content).digest("base64");
  const links = remembered.get(key) ?? readLinks(content);
  remembered.delete(key);
  remembered.set(key, links);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
  return links;
}

export function linkedPageSlugs(content: string, source: URL, targetSpaceKey: string, options: WikiLinkOptions) {
  const linked = new Set<string>();
  function add(spaceKey: string, slug: string) {
    if (spaceKey === targetSpaceKey && slug !== "new" && slug !== "settings") linked.add(slug);
  }
  for (const link of linksOf(content)) {
    if ("wiki" in link) {
      const target = resolveWikiLink(link.wiki, options);
      if (target?.kind === "page" && target.slug) add(target.spaceKey, target.slug);
      continue;
    }
    const url = URL.parse(link.href, source);
    if (url?.origin !== source.origin) continue;
    const match = /^\/s\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) continue;
    try {
      add(decodeURIComponent(match[1]), decodeURIComponent(match[2]));
    } catch {
      // 잘못 인코딩된 주소 하나가 나머지 문서의 검사를 막지 않도록 한다.
    }
  }
  return linked;
}
