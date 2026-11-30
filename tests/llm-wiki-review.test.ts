import { describe, expect, it } from "vitest";
import { rankWikiTopics, wikiTopicsToken } from "@/lib/llm-wiki-review";

const topics = [
  { key: "alert", title: "알림 소음 관리", text: "지연 경고는 업무 시간에 모아서 확인합니다. 복구와 재발이 반복되는 경보는 묶어서 보냅니다." },
  { key: "rollout", title: "단계적 배포", text: "카나리 첫 구간은 오류율과 승인 지연을 확인한 뒤 확대합니다. 주말 저유량 배포는 리허설로 취급합니다." },
  { key: "settlement", title: "정산 대사", text: "영업일 기준으로 카드 매입 대사를 확정합니다. 입금 차이와 수수료를 분리해서 기록합니다." },
];

describe("새 주제와 기존 주제의 겹침 순위", () => {
  it("제목이 달라도 같은 내용을 다루는 주제를 먼저 놓는다", () => {
    const ranked = rankWikiTopics("카나리 첫 구간의 승인 조건 확정\n첫 구간에서 오류율을 확인한 뒤 다음 구간으로 확대합니다.", topics);
    expect(ranked[0].key).toBe("rollout");
    expect(ranked).toHaveLength(3);
  });

  it("모든 주제에 흔한 어미만 겹치면 순위를 올리지 않는다", () => {
    const ranked = rankWikiTopics("매입 대사에서 수수료를 따로 확인합니다.", topics);
    expect(ranked[0].key).toBe("settlement");
  });

  it("겹치는 내용이 없어도 주제를 빼지 않고 키 순서로 돌려준다", () => {
    expect(rankWikiTopics("xyz", topics).map(topic => topic.key)).toEqual(["alert", "rollout", "settlement"]);
    expect(rankWikiTopics("무엇이든", [])).toEqual([]);
  });
});

describe("기존 주제 목록 확인 토큰", () => {
  it("같은 주제 집합이면 순서와 무관하게 같고, 주제가 늘거나 스페이스가 다르면 달라진다", () => {
    const token = wikiTopicsToken("space-1", ["b", "a"]);
    expect(token).toMatch(/^[0-9a-f]{16}$/);
    expect(wikiTopicsToken("space-1", ["a", "b"])).toBe(token);
    expect(wikiTopicsToken("space-1", ["a", "b", "c"])).not.toBe(token);
    expect(wikiTopicsToken("space-2", ["a", "b"])).not.toBe(token);
    // Joining keys must not let two different sets collide.
    expect(wikiTopicsToken("space-1", ["a-b"])).not.toBe(wikiTopicsToken("space-1", ["a", "b"]));
  });
});
