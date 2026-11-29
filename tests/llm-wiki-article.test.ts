import { describe, expect, it } from "vitest";
import { readWikiArticleInput, staleWikiArticle, visibleWikiArticle } from "@/lib/llm-wiki-input";

const lead = { heading: null, paragraphs: [{ text: " 두 조건을 모두 확인한다. ", refs: ["기준", "사례"] }] };
const section = { heading: " 예외 ", paragraphs: [{ text: "표본이 부족하면 기다린다.", refs: ["사례"] }] };
const input = (sections: unknown, expectedVersion = 2, expectedArticleVersion = 0) =>
  readWikiArticleInput(new Request("http://wiki.test", {
    method: "PUT", body: JSON.stringify({ expectedVersion, expectedArticleVersion, sections }),
  }));

describe("LLM Wiki 주제 본문", () => {
  it("도입부와 소제목의 순서를 보존하고 근거 키와 문단을 정리한다", async () => {
    const result = await input([{ ...lead, paragraphs: [{ text: " 결론 ", refs: ["기준".normalize("NFD")] }] }, section]);
    expect(result.sections).toEqual([
      { heading: null, paragraphs: [{ text: "결론", refs: ["기준"] }] }, { ...section, heading: "예외" },
    ]);
  });

  it.each([
    [], [section], [lead, lead], [{ ...lead, paragraphs: [] }],
    [{ ...lead, paragraphs: [{ text: " ", refs: ["기준"] }] }],
    [{ ...lead, paragraphs: [{ text: "본문", refs: [] }] }],
    [{ ...lead, paragraphs: [{ text: "본문", refs: ["기준", "기준".normalize("NFD")] }] }],
    [{ ...lead, paragraphs: [{ text: "본문", refs: ["다른/스페이스"] }] }],
  ].map(sections => ({ sections })))("잘못된 도입부·문단·근거를 거부한다", async ({ sections }) => {
    await expect(input(sections)).rejects.toMatchObject({ status: 400 });
  });

  it("버전과 요청의 크기를 검사한다", async () => {
    await expect(input([lead], 0)).rejects.toMatchObject({ status: 400 });
    await expect(input([lead], 2, -1)).rejects.toMatchObject({ status: 400 });
    await expect(input([{ ...lead, paragraphs: ["a".repeat(512 * 1024)] }])).rejects.toMatchObject({ status: 413 });
  });

  it("주제 버전 또는 열람 가능한 근거가 달라지면 본문 전체를 숨긴다", async () => {
    const { sections } = await input([lead, section]);
    const article = { topicVersion: 2, sections };
    expect(visibleWikiArticle(2, ["사례", "기준"], article)).toEqual({ sections });
    expect(visibleWikiArticle(3, ["사례", "기준"], article)).toBeNull();
    expect(visibleWikiArticle(2, ["기준"], article)).toBeNull();
    expect(visibleWikiArticle(2, ["사례", "기준", "복원"], article)).toBeNull();
    expect(visibleWikiArticle(2, ["사례", "기준"], null)).toBeNull();
  });

  it("주제 버전이 올라가도 인용한 근거를 모두 열람할 수 있으면 이전 본문을 기준 버전과 함께 돌려준다", async () => {
    const { sections } = await input([lead, section]);
    const article = { topicVersion: 2, sections };
    expect(staleWikiArticle(3, ["사례", "기준", "예외"], article)).toEqual({ topicVersion: 2, sections });
  });

  it("현재 본문이거나 인용한 근거가 숨겨졌으면 이전 본문을 돌려주지 않는다", async () => {
    const { sections } = await input([lead, section]);
    const article = { topicVersion: 2, sections };
    expect(staleWikiArticle(2, ["사례", "기준"], article)).toBeNull();
    expect(staleWikiArticle(3, ["기준", "예외"], article)).toBeNull();
    expect(staleWikiArticle(3, ["사례", "기준"], null)).toBeNull();
  });
});
