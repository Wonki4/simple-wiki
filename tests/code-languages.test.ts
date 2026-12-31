import { expect, it } from "vitest";
import { bundledLanguages, createHighlighter, getSingletonHighlighter } from "shiki";
import { renderMarkdown } from "@/lib/markdown";

const themes = { light: "github-light", dark: "github-dark" };
const render = async (markdown: string) => (await renderMarkdown(markdown, { spaceKey: "eng", destinations: new Map() })).html;
const loaded = async () => (await getSingletonHighlighter()).getLoadedLanguages();

// 언어 300여 개를 모두 읽으면 서버를 켠 뒤 처음 여는 문서가 몇 초씩 늦는다.
it("문서에 나온 언어만 읽는다", async () => {
  await render("코드가 없는 문서");
  expect(await loaded()).toEqual([]);
  await render("```yaml\na: 1\n```\n\n```없는언어\n{}\n```\n\n    들여쓴 코드");
  expect(await loaded()).toContain("yaml");
  expect(await loaded()).not.toContain("python");
});

it("백틱이 아주 길게 이어진 문서도 바로 그린다", async () => {
  for (const markdown of ["`".repeat(50_000), "`".repeat(25_000) + " ".repeat(25_000), "~".repeat(50_000)]) {
    const started = performance.now();
    await render(`${markdown}\n`);
    expect(performance.now() - started).toBeLessThan(2000);
  }
}, 30_000);

it("모든 언어를 읽었을 때와 색이 같다", async () => {
  const nested = "---\na: 1\n---\n\n<b class=\"x\">글</b>\n<script>let b = 1</script>\n\n```ts\nconst z = 1;\n```\n";
  const samples: [lang: string, code: string][] = [
    ["ts", "const x: number = 1;"], ["yml", "a: [1, true]"], ["sh", "kubectl get pods | grep a"], ["dockerfile", "FROM node:22 AS a"],
    ["html", "<script>let b = 1</script><style>a{color:red}</style>"], ["TS", "const x = 1;"], ["zzz", "a: 1"], ["text", "a: 1"],
    ["md", nested], ["markdown", nested], ["mdx", nested],
  ];
  const html = await render(samples.map(([lang, code]) => `~~~${lang} title="예시"\n${code}\n~~~`).join("\n\n") + "\n\n> - ```py\n>   def f(): pass\n>   ```");
  const all = await createHighlighter({ themes: Object.values(themes), langs: Object.keys(bundledLanguages) });
  const blocks = html.match(/<pre class="shiki[\s\S]*?<\/pre>/g)!;
  const colors = (block: string) => [...block.matchAll(/<span style="([^"]+)">([^<]*)/g)].map(([, style, text]) => [style, text]);
  const expected = [...samples, ["py", "def f(): pass"]].map(([lang, code]) =>
    all.codeToHtml(code.replace(/\n$/, ""), { lang: lang in bundledLanguages ? lang : "text", themes, defaultColor: "light" }));
  expect(blocks.map(colors)).toEqual(expected.map(colors));
}, 30_000);
