import { createHash } from "node:crypto";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import { visit } from "unist-util-visit";
import { decodeString } from "./markdown-text";
import { readingMarkup, type Section } from "./reading-markup";
import { slugify } from "./slug";
import {
  resolveWikiLink, shownLabel, splitWikiTarget, uniqueWikiLinks, walkWikiLinks, wikiLinkPattern, type WikiLink, type WikiLinkOptions,
} from "./wiki-links";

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

// 화면에 링크로 나오는 것(links), 그림 주소, [[대상]], 소제목 id를 적힌 그대로 모은다. 문서 이름으로 푸는 일은 이름이 바뀔 수 있어 읽을 때마다 한다.
function readDocument(content: string) {
  const tree = parser.parse(content);
  const wiki: WikiLink[] = [];
  walkWikiLinks(tree, (link, explicitLabel) => ({
    type: "link", url: "", data: { hProperties: { wikiLink: wiki.push(link) - 1 } },
    children: [{ type: "text", value: shownLabel(link, explicitLabel) }],
  }), content);
  const html = toHtml.runSync(tree);
  const links: DocumentLink[] = [], images: string[] = [];
  visit(html, "element", ({ tagName, properties: { href, src, wikiLink } }) => {
    if (tagName === "img" && typeof src === "string") images.push(src);
    if (tagName !== "a") return;
    if (typeof wikiLink === "number") links.push({ wiki: wiki[wikiLink] });
    else if (typeof href === "string") links.push({ href });
  });
  const sections: Section[] = [];
  readingMarkup(sections)(html);
  return { links, images, linkTargets: uniqueWikiLinks(wiki).map(link => link.target), sectionIds: sections.map(section => section.id) };
}

// 본문마다 한 번만 해석한다. 본문의 해시가 열쇠라 내용이 바뀌면 새로 해석하고, 오래 안 쓴 것부터 버린다.
const MAX_REMEMBERED = 5000;
const remembered = new Map<string, ReturnType<typeof readDocument>>();
function documentOf(content: string) {
  const key = createHash("sha256").update(content).digest("base64");
  const document = remembered.get(key) ?? readDocument(content);
  remembered.delete(key);
  remembered.set(key, document);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
  return document;
}

// 상대 주소와 문서 자신을 가리키는 주소를 알아보도록, 실제로는 없는 사이트와 문서를 기준으로 푼다.
const relativeBase = () => new URL("/s/:own/:self", `${documentUrl("", "").protocol}//relative.invalid`);
const siteOf = (url: URL, base: URL) => url.origin === base.origin ? "" : url.origin;

/** Page에 적는 [[대상]], 소제목 id, 첨부파일. 칸의 뜻은 schema.prisma에 있다. 본문을 바꿀 때 linksVersion과 함께 저장한다. */
export function linkFields(content: string) {
  const { links, images, linkTargets, sectionIds } = documentOf(content);
  const base = relativeBase();
  const attachmentRefs = new Set<string>();
  for (const target of [...links.flatMap(link => "href" in link ? link.href : []), ...images]) {
    const url = URL.parse(target, base);
    const id = url && attachmentOfPath(url.pathname);
    if (id) attachmentRefs.add(`${siteOf(url, base)}/${id}`);
  }
  return { linkTargets, sectionIds, attachmentRefs: [...attachmentRefs] };
}

function attachmentOfPath(pathname: string) {
  const match = /^\/api\/attachments\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return id.includes("\0") ? null : id; // DB는 0번 글자를 받지 않는다.
  } catch {
    return null;
  }
}

export interface LinkRow {
  space: string | null; // 적힌 스페이스 키. null이면 링크를 적은 문서의 스페이스
  slug: string;
  address: string | null;
  unlessName: string | null;
}

/** 본문의 링크를 PageLink에 적을 모양으로 바꾼다. 칸의 뜻은 schema.prisma의 PageLink에 있다. */
export function linkRows(content: string): LinkRow[] {
  const base = relativeBase();
  const rows = new Map<string, LinkRow>();
  function add(row: LinkRow) { rows.set(JSON.stringify(Object.values(row)), row); }
  for (const link of documentOf(content).links) {
    if ("wiki" in link) {
      const { slug, space = null, section, target } = link.wiki;
      if (!slug) continue;
      const title = (space !== null || section !== undefined) && slugify(target) || null;
      add({ space, slug, address: null, unlessName: title });
      if (title) add({ space: null, slug: title, address: null, unlessName: null });
      continue;
    }
    const url = URL.parse(link.href, base);
    const page = url && pageOfPath(url.pathname);
    if (!page || page.slug === ":self") continue;
    add({ space: page.spaceKey === ":own" ? null : page.spaceKey, slug: page.slug,
      address: siteOf(url, base), unlessName: null });
  }
  return [...rows.values()];
}

// 정적 화면(new, settings)과 주소가 같은 문서는 열 수 없다.
export const canOpen = (slug: string) => slug !== "new" && slug !== "settings";

function pageOfPath(pathname: string) {
  const match = /^\/s\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    const [spaceKey, slug] = [decodeURIComponent(match[1]), decodeURIComponent(match[2])];
    // DB는 0번 글자를 받지 않으므로 그런 주소의 문서는 없다.
    return canOpen(slug) && !`${spaceKey}${slug}`.includes("\0") ? { spaceKey, slug } : null;
  } catch {
    return null; // 잘못 인코딩된 주소 하나가 나머지 링크를 막지 않도록 한다.
  }
}

export function linkedPageSlugs(content: string, source: URL, targetSpaceKey: string, options: WikiLinkOptions) {
  const linked = new Set<string>();
  for (const link of documentOf(content).links) {
    if ("wiki" in link) {
      const target = resolveWikiLink(link.wiki, options);
      if (target?.kind === "page" && target.slug && canOpen(target.slug) && target.spaceKey === targetSpaceKey) linked.add(target.slug);
      continue;
    }
    const url = URL.parse(link.href, source);
    const page = url?.origin === source.origin && pageOfPath(url.pathname);
    if (page && page.spaceKey === targetSpaceKey) linked.add(page.slug);
  }
  return linked;
}
