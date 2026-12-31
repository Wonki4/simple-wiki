import { SKIP, visit } from "unist-util-visit";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, PhrasingContent } from "mdast";
import { sectionId, slugify } from "./slug";
import { textSourceOffsets } from "./markdown-text";
import { isWikiLinkName } from "./wiki-page-slug";

const parser = unified().use(remarkParse).use(remarkGfm);
export const wikiLinkPattern = /\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]+))?\]\]/g;

export interface WikiLink {
  target: string;
  label: string;
  slug: string;
  space?: string;
  section?: string;
}

export function splitWikiTarget(target: string) {
  const scope = /^([a-z0-9][a-z0-9-]{1,31}):/.exec(target);
  const rest = target.slice(scope?.[0].length ?? 0);
  const hash = rest.indexOf("#");
  return { space: scope?.[1], name: (hash < 0 ? rest : rest.slice(0, hash)).trim(),
    section: hash < 0 ? undefined : rest.slice(hash + 1).trim() };
}

export function wikiLinkOf(target: string, label = target): WikiLink {
  const { space, name, section } = splitWikiTarget(target);
  return { target, slug: slugify(name), label: label.trim(), ...(space && { space }), ...(section !== undefined && { section }) };
}

// 렌더링과 백링크 색인이 같은 텍스트 노드를 해석한다. 기존 링크 안에는 링크를 중첩하지 않는다.
// explicitLabel: [[대상|라벨]]처럼 라벨을 직접 적었는가
export function walkWikiLinks(tree: Root, onLink: (link: WikiLink, explicitLabel: boolean) => PhrasingContent | void, source?: string) {
  visit(tree, (node, index, parent) => {
    if (node.type === "link" || node.type === "linkReference") return SKIP;
    if (node.type !== "text" || index === undefined || !parent) return;
    if (!node.value.includes("[[")) return;
    const children: PhrasingContent[] = [];
    const raw = source?.slice(node.position?.start.offset, node.position?.end.offset);
    const offsets = raw === undefined ? null : textSourceOffsets(raw, node.value);
    let end = 0;
    for (const match of node.value.matchAll(wikiLinkPattern)) {
      if (raw !== undefined) {
        if (!offsets) continue;
        const start = offsets[match.index];
        const close = offsets[match.index + match[0].length - 2];
        if (raw.slice(start, start + 2) !== "[[" || raw.slice(close, close + 2) !== "]]") continue;
        let slashes = 0;
        for (let i = start - 1; raw[i] === "\\"; i--) slashes++;
        if (slashes % 2) continue;
      }
      const link = wikiLinkOf(match[1].trim(), match[2]);
      if (!link.slug && !(link.section && link.target.startsWith("#"))) continue;
      const child = onLink(link, match[2] !== undefined);
      if (!child) continue;
      if (end < match.index) children.push({ type: "text", value: node.value.slice(end, match.index) });
      children.push(child);
      end = match.index + match[0].length;
    }
    if (!children.length) return;
    if (end < node.value.length) children.push({ type: "text", value: node.value.slice(end) });
    parent.children.splice(index, 1, ...children);
    return index + children.length;
  });
}

/** 같은 곳으로 가는 링크는 먼저 나온 것 하나만 남긴다. */
export function uniqueWikiLinks(all: WikiLink[]): WikiLink[] {
  const links = new Map<string, WikiLink>();
  for (const link of all) {
    const key = JSON.stringify([link.space, link.slug, link.section === undefined ? null : link.target]);
    if (!links.has(key)) links.set(key, link);
  }
  return [...links.values()];
}

export function extractWikiLinks(markdown: string): WikiLink[] {
  const links: WikiLink[] = [];
  walkWikiLinks(parser.parse(markdown), link => { links.push(link); }, markdown);
  return uniqueWikiLinks(links);
}

// 라벨 없는 [[wiki/…]]는 주소 접두사 없이 이름만 보인다(섹션 링크는 일반 링크와 같은 모양에서 접두사만 뺀다).
export function shownLabel(link: WikiLink, explicitLabel: boolean) {
  return !explicitLabel && isWikiLinkName(link.label) ? link.label.replace(/^\s*wiki\//i, "") : link.label;
}

export interface WikiLinkOptions {
  spaceKey: string;
  destinations: Map<string, string>;
  otherSpaces?: Map<string, Map<string, string>>;
}

type ResolvedWikiLink =
  | { kind: "missing"; spaceKey: string; title: string }
  | { kind: "page"; spaceKey: string; slug: string; section?: string };

// 빈 slug는 현재 문서, null은 열람 범위 밖의 스페이스다.
export function resolveWikiLink(link: WikiLink, options: WikiLinkOptions): ResolvedWikiLink | null {
  // ':'와 '#'가 들어간 기존 로컬 문서의 제목을 먼저 확인한다.
  if (link.slug && (link.space || link.section !== undefined)) {
    const literal = options.destinations.get(slugify(link.target));
    if (literal) return { kind: "page", spaceKey: options.spaceKey, slug: literal };
  }

  const spaceKey = link.space ?? options.spaceKey;
  const names = spaceKey === options.spaceKey ? options.destinations : options.otherSpaces?.get(spaceKey);
  if (!names) return null;
  const slug = link.slug ? names.get(link.slug) : "";
  return slug === undefined
    ? { kind: "missing", spaceKey, title: splitWikiTarget(link.target).name }
    : { kind: "page", spaceKey, slug, section: link.section };
}

export function remarkWikiLinks(options: WikiLinkOptions) {
  return (tree: Root, file: { value?: unknown }) => walkWikiLinks(tree, (link, explicitLabel) => {
    const target = resolveWikiLink(link, options);
    const text = { type: "text" as const, value: shownLabel(link, explicitLabel) };
    if (!target || (link.space && target.kind === "missing")) return text;

    const home = `/s/${target.spaceKey}`;
    // 없는 LLM Wiki 페이지는 문서 만들기 링크로 이어 주지 않는다.
    if (target.kind === "missing" && isWikiLinkName(target.title)) return {
      ...text, data: { hName: "span", hProperties: { className: ["wiki-link", "wiki-link-missing"], title: "아직 없는 LLM Wiki 페이지" } },
    };
    if (target.kind === "missing") return {
      type: "link", url: `${home}/new?title=${encodeURIComponent(target.title)}`,
      data: { hProperties: { className: ["wiki-link", "wiki-link-missing"] } }, children: [text],
    };
    const fragment = target.section ? `#${encodeURIComponent(sectionId(target.section))}` : "";
    return {
      type: "link", url: (target.slug ? `${home}/${encodeURIComponent(target.slug)}` : "") + fragment,
      data: { hProperties: { className: ["wiki-link"] } }, children: [text],
    };
  }, typeof file.value === "string" ? file.value : undefined);
}
