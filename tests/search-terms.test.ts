import { describe, expect, it } from "vitest";
import { foldText, searchExcerpt, searchTerms } from "../src/lib/search-terms";

describe("searchTerms", () => {
  it("띄어쓰기로 나누고 같은 낱말은 한 번만 쓴다", () => {
    expect(searchTerms("  배포   절차 배포 ")).toEqual(["배포", "절차"]);
    expect(searchTerms("Deploy deploy DÉPLOY")).toEqual(["Deploy"]);
    expect(searchTerms("   ")).toEqual([]);
  });

  it("따옴표로 묶은 말은 나누지 않는다", () => {
    expect(searchTerms("\"배포 절차\" 롤백")).toEqual(["배포 절차", "롤백"]);
    expect(searchTerms("“blue  green” x")).toEqual(["blue green", "x"]);
  });

  it("낱말을 둘러싼 문장부호만 떼고 뜻이 있는 기호는 남긴다", () => {
    expect(searchTerms("배포, (절차)?")).toEqual(["배포", "절차"]);
    expect(searchTerms(".env C# 100% max_tokens c:\\temp \\ --force")).toEqual([".env", "C#", "100%", "max_tokens", "c:\\temp", "\\", "--force"]);
    // 부호뿐이면 버리지 않고 그대로 찾는다.
    expect(searchTerms("?")).toEqual(["?"]);
  });

  it("붙여 넣은 긴 글은 앞의 20개 낱말로만 찾는다", () => {
    expect(searchTerms(Array.from({ length: 50 }, (_, i) => `w${i}`).join(" "))).toHaveLength(20);
  });
});

describe("searchTerms 속도", () => {
  it("문장부호만 길게 붙인 검색어에서도 오래 걸리지 않는다", () => {
    const started = performance.now();
    for (let i = 0; i < 5; i++) searchTerms(`${")".repeat(15000)}a`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("foldText", () => {
  it("대소문자, 악센트, 전각·반각을 같은 글자로 만든다", () => {
    for (const [a, b] of [["Étape", "etape"], ["Đà Nẵng", "da nang"], ["Ｇｕｉｄｅ", "guide"], ["ｻｰﾊﾞｰ", "サーバー"], ["ΟΔΟΣ", "οδος"], ["한글".normalize("NFD"), "한글"]]) {
      expect(foldText(a), a).toBe(foldText(b));
    }
  });
  it("일본어 탁점은 남긴다", () => {
    expect(foldText("ば")).not.toBe(foldText("は"));
  });
});

describe("searchExcerpt", () => {
  const filler = "앞부분 설명입니다. ".repeat(60);

  it("낱말이 나온 곳을 원래 글자 그대로 보여 주고 강조한다", () => {
    const text = searchExcerpt(`${filler}Étape du Déploiement ｻｰﾊﾞｰ`, ["deploiement", "サーバー"]);
    expect(text).toContain("Étape du [[HL]]Déploiement[[/HL]] [[HL]]ｻｰﾊﾞｰ[[/HL]]");
    expect(text.length).toBeLessThan(260);
  });

  it("낱말이 가장 많이 모인 곳을 고른다", () => {
    const text = searchExcerpt(`배포 이야기. ${filler}여기서 배포 절차를 설명한다. ${filler}절차 끝`, ["배포", "절차"]);
    expect(text).toContain("여기서 [[HL]]배포[[/HL]] [[HL]]절차[[/HL]]를 설명한다");
  });

  it("겹치는 낱말은 한 번에 강조한다", () => {
    expect(searchExcerpt("재배포한다", ["배포", "재배", "포한"])).toBe("[[HL]]재배포한[[/HL]]다");
  });

  it("본문에 낱말이 없으면 앞부분을 보여 준다", () => {
    expect(searchExcerpt("본문 첫 줄", ["릴리스"])).toBe("본문 첫 줄");
    expect(searchExcerpt("", ["릴리스"])).toBe("");
  });

  it("그림 글자를 반으로 자르지 않는다", () => {
    const text = searchExcerpt(`${"😀".repeat(300)}배포${"😀".repeat(300)}`, ["배포"]);
    expect(text).toContain("[[HL]]배포[[/HL]]");
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it("여러 글자로 풀리는 문자가 가득한 본문에서도 오래 걸리지 않는다", () => {
    // \uFDFA 한 글자는 18글자로 풀린다. 결과 50건을 만드는 동안 서버가 멈추면 안 된다.
    const text = "\uFDFA".repeat(1600);
    const terms = searchTerms("\u0635 \u0644 \u0649 \u0627 \u0647 \u0639 \u064A \u0648 \u0633 \u0645");
    const started = performance.now();
    for (let i = 0; i < 5; i++) expect(searchExcerpt(text, terms)).toContain("[[HL]]");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
