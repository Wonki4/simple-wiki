import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeSanitize from "rehype-sanitize";
import { markdownSchema } from "./markdown-schema";
import { footnoteLinks } from "./footnote-links";
import rehypeShiki from "@shikijs/rehype";
import { bundledLanguages, type BundledLanguage } from "shiki";
import rehypeStringify from "rehype-stringify";
import { readingMarkup, type Section } from "./reading-markup";
import { type WikiLinkOptions, remarkWikiLinks } from "./wiki-links";

// 색을 입힐 언어. 정하지 않으면 shiki가 300여 개를 모두 읽어, 서버를 켠 뒤 처음 여는 문서가 몇 초씩 늦는다.
// 마크다운 블록 안에 나오는 언어도 함께 찾는다.
function codeLanguages(markdown: string) {
  // 기호가 이어진 줄은 처음부터 끝까지 한 번만 본다. 중간부터 다시 맞춰 보면 백틱이 아주 긴 문서에서 서버가 멈춘다.
  const names = new Set([...markdown.matchAll(/(?<![`~])(?:`{3,}(?!`)|~{3,}(?!~))[ \t]*([^\s`]+)/g)].map(([, name]) => name));
  // 마크다운 블록에는 HTML 태그와 머리말(YAML)이 이름 없이 섞여 나온다.
  if (["md", "markdown", "mdx"].some(name => names.has(name))) for (const name of ["html-derivative", "yaml", "tsx"]) names.add(name);
  return [...names].filter((name): name is BundledLanguage => Object.hasOwn(bundledLanguages, name));
}

// sanitize는 shiki보다 먼저 실행한다. shiki가 넣는 style 속성이 살아남도록.

export async function renderMarkdown(markdown: string, opts: WikiLinkOptions) {
  const sections: Section[] = [];
  const file = await unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkWikiLinks, opts)
    .use(remarkRehype)
    .use(rehypeSanitize, markdownSchema)
    .use(footnoteLinks)
    .use(readingMarkup, sections)
    .use(rehypeShiki, {
      // 라이트 색을 인라인 color로, 다크 색을 --shiki-dark CSS 변수로 내보낸다.
      // globals.css가 prefers-color-scheme: dark에서 --shiki-dark를 활성화한다.
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: "light",
      langs: codeLanguages(markdown),
      fallbackLanguage: "text",
    })
    .use(rehypeStringify)
    .process(markdown);
  return { html: String(file), sections };
}
