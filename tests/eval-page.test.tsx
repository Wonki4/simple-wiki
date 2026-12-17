import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: unknown }) => createElement("a", { href, ...rest }, children as never),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/components/WikiShell", () => ({
  WikiShell: ({ children }: { children?: unknown }) => createElement("div", null, children as never),
}));
const access = vi.hoisted(() => ({ requireSession: vi.fn(), listReadableSpaces: vi.fn() }));
vi.mock("@/lib/access", () => access);
const history = vi.hoisted(() => ({
  listEvalSpaces: vi.fn(),
  getRunDetail: vi.fn(),
  latestByModel: vi.fn(),
  listRuns: vi.fn(),
}));
vi.mock("@/lib/eval-history", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/eval-history")>();
  return { ...real, ...history };
});

import EvalPage from "@/app/eval/page";
import { EvalHistory } from "@/components/EvalHistory";
import type { RunDetail, RunRow } from "@/lib/eval-history";

const now = new Date("2026-12-17T01:00:00Z");
const space = { id: "s1", key: "eng", name: "엔지니어링" };

function row(over: Partial<RunRow> = {}): RunRow {
  return {
    id: "r1",
    startedAt: new Date("2026-12-17T00:00:00Z"),
    finishedAt: new Date("2026-12-17T00:12:00Z"),
    heartbeatAt: new Date("2026-12-17T00:12:00Z"),
    model: "gpt-x",
    judgeModel: "judge-y",
    status: "done",
    trigger: "manual",
    done: 33,
    total: 33,
    failure: null,
    focusArm: "wiki-first",
    focusLabel: "위키 먼저",
    accuracyText: "84.8% 28/33 (69~94%)",
    fabricated: 0,
    questionSetVersion: null,
    ...over,
  };
}

function detail(over: Partial<RunDetail> = {}): RunDetail {
  return {
    ...row(),
    spaceId: "s1",
    clientRunId: "20261217-0000",
    arms: "source,wiki,wiki-first",
    questionCount: 33,
    questionSha256: "abcdef0123456789abcdef",
    wrongTotal: 1,
    promptTokens: 1234567n,
    completionTokens: 89n,
    board: {
      warning: null,
      title: "t",
      counts: "33문항 3방식",
      removed: [],
      columns: ["방식", "전체"],
      rows: [
        { sub: false, cells: ["위키 먼저", "84.8% 28/33 (69~94%)"] },
        { sub: true, cells: ["위키 질문만", "66.7% 8/12 (39~87%)"] },
      ],
      notes: ["뒤처진 위키 질문만: 없음"],
      list: null,
    },
    wrongAnswers: [
      { qid: "q1", question: "배포는 어떻게 하나요?", armLabel: "위키 먼저", verdictLabel: "틀림", causeLabel: null, answer: null },
    ],
    ...over,
  };
}

type Props = Parameters<typeof EvalHistory>[0];
function render(over: Partial<Props> = {}): string {
  const props: Props = {
    spaces: [space],
    space,
    scores: [{ model: "gpt-x", run: row(), previousAccuracy: null }],
    list: { runs: [row()], page: 1, totalPages: 1, models: ["gpt-x"] },
    model: null,
    detail: null,
    missingRun: false,
    activeModels: [],
    now,
    timeZone: "Asia/Seoul",
    ...over,
  };
  return renderToStaticMarkup(createElement(EvalHistory, props));
}

describe("EvalPage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("전체 관리자가 아니면 /denied로 보내고 아무것도 읽지 않는다", async () => {
    access.requireSession.mockResolvedValue({ isWikiAdmin: false });
    await expect(EvalPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/denied");
    expect(history.listEvalSpaces).not.toHaveBeenCalled();
    expect(history.getRunDetail).not.toHaveBeenCalled();
    expect(access.listReadableSpaces).not.toHaveBeenCalled();
  });
});

describe("EvalHistory", () => {
  it("점수와 점수표의 글자를 그대로 찍는다", () => {
    const html = render({ detail: detail() });
    expect(html).toContain("84.8% 28/33 (69~94%)");
    expect(html).toContain("66.7% 8/12 (39~87%)");
    expect(html).toContain("뒤처진 위키 질문만: 없음");
    expect(html).toContain("첫 실행");
  });

  it("틀린 답과 상세 머리", () => {
    const html = render({
      detail: detail({
        wrongAnswers: [
          { qid: "q1", question: "배포는 어떻게 하나요?", armLabel: "위키 먼저", verdictLabel: "틀림", causeLabel: null, answer: null },
          { qid: "q2", question: "롤백은?", armLabel: "원본", verdictLabel: "틀림", causeLabel: "찾지 못함", answer: "틀린 답" },
        ],
        wrongTotal: 2,
      }),
    });
    expect(html).toContain("틀린 답");
    expect(html).toContain("배포는 어떻게 하나요?");
    expect(html).toContain("명령");
    expect(html).toContain("입력 1,234,567 · 출력 89");
    expect(html).toMatch(/data-label="답"[^>]*>-</);
  });

  it("못 실은 틀린 답을 알린다", () => {
    const html = render({
      detail: detail({
        wrongTotal: 2500,
        wrongAnswers: [
          { qid: "q1", question: "가", armLabel: "a", verdictLabel: "틀림", causeLabel: null, answer: "x" },
          { qid: "q2", question: "나", armLabel: "a", verdictLabel: "틀림", causeLabel: null, answer: "y" },
        ],
      }),
    });
    expect(html).toContain("틀린 답 2500개 가운데 2개를 보입니다.");
  });

  it("실패한 실행은 이유를 보인다", () => {
    const failed = row({ status: "failed", failure: "모델이 도구 호출을 돌려주지 않았습니다.", accuracyText: null });
    const html = render({ list: { runs: [failed], page: 1, totalPages: 1, models: ["gpt-x"] } });
    expect(html).toContain("실패");
    expect(html).toContain("모델이 도구 호출을 돌려주지 않았습니다.");
  });

  it("이유가 있는 줄은 이유 줄을 하나 더 그리고, 이유가 없는 줄은 그리지 않는다", () => {
    const reason = "LLM에 닿지 못했습니다: 연결 실패";
    const runs = [
      row({ id: "r1", status: "failed", failure: reason, accuracyText: null }),
      row({ id: "r2" }),
      row({ id: "r3", status: "abandoned", failure: null, accuracyText: null }),
      row({ id: "r4", status: "partial", failure: "덜 풀린 이유", accuracyText: null }), // 실패·중단이 아니면 보이지 않는다
    ];
    const html = render({ detail: detail({ id: "r1" }), list: { runs, page: 1, totalPages: 1, models: ["gpt-x"] } });
    const section = html.indexOf('<h2 class="section-title">실행 이력</h2>');
    const tbody = html.slice(html.indexOf("<tbody>", section), html.indexOf("</tbody>", section));
    const trs = tbody.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? [];
    expect(trs).toHaveLength(5);
    // 실행 줄 + 바로 아래의 이유 줄(빈 칸 하나 + 답 모델 칸부터 다섯 칸을 잇는 칸)
    expect(trs[0]).toMatch(/^<tr aria-current="true" class="eval-has-reason">/);
    expect(trs[0]).toContain(`<div class="eval-reason-inline muted whitespace-pre-wrap break-words">${reason}</div>`);
    expect(trs[1]).toBe(`<tr class="eval-reason-row"><td></td><td colSpan="5" class="muted whitespace-pre-wrap break-words">${reason}</td></tr>`);
    for (const tr of trs.slice(2)) {
      expect(tr).not.toContain("eval-reason");
      expect(tr).not.toContain("덜 풀린 이유");
    }
    expect(html.match(/class="eval-reason-row"/g)).toHaveLength(1);
  });

  it("실패한 실행의 상세에는 상태와 이유가 그 순서로 있다", () => {
    const html = render({ detail: detail({ status: "failed", failure: "모델이 도구 호출을 돌려주지 않았습니다." }) });
    const labels = [...html.matchAll(/<dt class="muted">([^<]*)<\/dt>/g)].map((m) => m[1]);
    expect(labels.slice(0, 5)).toEqual(["스페이스", "시작 시각", "상태", "이유", "답 모델"]);
    expect(html).toMatch(/<dt class="muted">상태<\/dt><dd[^>]*>실패<\/dd>/);
    expect(html).toMatch(/<dt class="muted">이유<\/dt><dd[^>]*>모델이 도구 호출을 돌려주지 않았습니다\.<\/dd>/);
  });

  it("이유가 없는 실행의 상세에는 이유 줄이 없고, 상태는 이력 표와 같은 글이다", () => {
    const running = detail({ status: "running", done: 3, total: 33, heartbeatAt: new Date(now.getTime() - 60_000) });
    const html = render({ detail: running });
    expect(html).toMatch(/<dt class="muted">상태<\/dt><dd[^>]*>도는 중 3\/33<\/dd>/);
    expect(html).not.toContain('<dt class="muted">이유</dt>');
    const stale = render({ detail: detail({ status: "running", heartbeatAt: new Date(now.getTime() - 10 * 60_000) }) });
    expect(stale).toMatch(/<dt class="muted">상태<\/dt><dd[^>]*>중단됨<\/dd>/);
  });

  it("없는 실행", () => {
    expect(render({ missingRun: true })).toContain("실행 기록이 없습니다.");
  });

  it("실행이 하나도 없을 때", () => {
    const html = render({ spaces: [], space: null, scores: [], list: { runs: [], page: 1, totalPages: 1, models: [] } });
    expect(html).toContain("아직 올라온 실행이 없습니다.");
    expect(html).not.toContain("<table");
  });

  it("버튼이 없다", () => {
    for (const html of [render(), render({ detail: detail() }), render({ missingRun: true }), render({ spaces: [], space: null })]) {
      expect(html).not.toContain("지금 돌리기");
      expect(html).not.toContain("취소");
    }
  });

  it("모델 이름이 든 링크", () => {
    const m = "org/모델 v2";
    const html = render({
      model: m,
      list: { runs: [row({ model: m })], page: 1, totalPages: 1, models: [m] },
    });
    expect(html).toContain("model=org%2F%EB%AA%A8%EB%8D%B8+v2");
  });

  it("상세로 가는 링크는 #run-detail로 끝나고 모델 거르기를 지킨다", () => {
    const m = "org/모델 v2";
    const html = render({
      model: m,
      list: { runs: [row({ model: m })], page: 1, totalPages: 1, models: [m] },
    });
    const href = /<a href="([^"]*run=r1[^"]*)"/.exec(html)?.[1] ?? "";
    expect(href.endsWith("#run-detail")).toBe(true);
    expect(href).toContain("model=org%2F%EB%AA%A8%EB%8D%B8+v2");
  });

  it("상세 구역에 id가 있다", () => {
    expect(render({ detail: detail() })).toContain('id="run-detail"');
    expect(render({ missingRun: true })).toContain('id="run-detail"');
  });

  it("보이는 실행의 줄만 aria-current가 붙는다", () => {
    const other = row({ id: "r2" });
    const html = render({ detail: detail(), list: { runs: [row(), other], page: 1, totalPages: 1, models: ["gpt-x"] } });
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<tr aria-current="true"><td[^>]*><a href="[^"]*run=r1[^"]*" class="font-semibold"/);
    expect(html).not.toMatch(/<tr aria-current="true"><td[^>]*><a href="[^"]*run=r2/);
  });

  it("부분 줄은 이름과 정확도만 찍고 빈 라벨 칸이 없다", () => {
    const html = render({
      detail: detail({
        board: {
          warning: null,
          title: "t",
          counts: "c",
          removed: [],
          columns: ["방식", "정확도", "불완전", "기반 오류"],
          rows: [{ sub: true, cells: ["위키에서 답함", "66.7% 8/12 (39~87%)"] }],
          notes: [],
          list: null,
        },
      }),
    });
    const tr = html.slice(html.indexOf("<tbody>", html.indexOf("기반 오류"))).split("</tr>")[0];
    expect(tr).toContain("66.7% 8/12 (39~87%)");
    expect(tr).not.toContain('data-label="불완전"');
    expect(tr).not.toContain('data-label="기반 오류"');
    expect(tr).toMatch(/colSpan="2"/i);
  });

  it("두 버튼은 btn-ghost다", () => {
    const html = render();
    expect(html).toContain('<button class="btn btn-ghost">보기</button>');
    expect(html).toContain('<button class="btn btn-ghost">거르기</button>');
  });

  it("틀린 답 표의 짧은 칸은 줄바꿈하지 않고 질문과 답은 줄바꿈한다", () => {
    const html = render({ detail: detail() });
    const tr = html.slice(html.indexOf('<td data-label="질문"')).split("</tr>")[0];
    const cell = (label: string) => new RegExp(`<td data-label="${label}"([^>]*)>`).exec(tr)?.[1] ?? "";
    for (const l of ["방식", "판정", "원인"]) expect(cell(l)).toContain("whitespace-nowrap");
    for (const l of ["질문", "답"]) {
      expect(cell(l)).not.toMatch(/whitespace-nowrap/);
      expect(cell(l)).toContain("whitespace-pre-wrap");
    }
  });

  it("숫자 칸: 지어냄과 점수표 셋째 열부터는 num, 정확도는 고정폭 숫자만", () => {
    const board = {
      warning: null,
      title: "t",
      counts: "c",
      removed: [],
      columns: ["방식", "정확도 (95% 구간)", "불완전", "답한 비율"],
      rows: [{ sub: false, cells: ["위키 먼저", "84.8% 28/33 (69~94%)", "2", "23/24"] }],
      notes: [],
      list: null,
    };
    const html = render({ detail: detail({ board }) });
    const classOf = (tag: string) => /class="([^"]*)"/.exec(tag)?.[1].split(" ") ?? [];
    const ths = (label: string) => [...html.matchAll(new RegExp(`<th([^>]*)>${label}</th>`, "g"))].map((m) => classOf(m[1]));
    const tds = (label: string) => [...html.matchAll(new RegExp(`<td data-label="${label.replace(/[()]/g, "\\$&")}"([^>]*)>`, "g"))].map((m) => classOf(m[1]));

    expect(ths("지어냄")).toHaveLength(2);
    for (const c of ths("지어냄")) expect(c).toContain("num");
    expect(tds("지어냄")).toHaveLength(2);
    for (const c of tds("지어냄")) expect(c).toEqual(expect.arrayContaining(["num", "tabular-nums"]));

    expect(ths("불완전")[0]).toContain("num");
    expect(tds("불완전")[0]).toEqual(expect.arrayContaining(["num", "tabular-nums"]));
    expect(ths("답한 비율")[0]).toContain("num");

    for (const label of ["정확도", "정확도 (95% 구간)", "같은 모델의 앞 실행"]) {
      const cells = tds(label);
      expect(cells.length, label).toBeGreaterThan(0);
      for (const c of cells) {
        expect(c, label).toContain("tabular-nums");
        expect(c, label).not.toContain("num");
      }
    }
    for (const label of ["정확도 (95% 구간)", "방식"]) for (const c of ths(label)) expect(c, label).not.toContain("num");
    expect(tds("방식")[0]).not.toContain("tabular-nums");
    for (const label of ["시각", "마지막 실행"]) expect(tds(label)[0], label).toContain("tabular-nums");
  });

  it("상세 머리의 숫자 값은 고정폭 숫자다", () => {
    const html = render({ detail: detail() });
    const dd = (label: string) => new RegExp(`<dt[^>]*>${label}</dt><dd class="([^"]*)"`).exec(html)?.[1].split(" ") ?? [];
    for (const label of ["질문", "걸린 시간", "토큰", "진행"]) expect(dd(label), label).toContain("tabular-nums");
    expect(dd("답 모델")).not.toContain("tabular-nums");
  });

  it("설정에 없는 모델의 점수 줄만 흐리게 하고 안내한다", () => {
    const html = render({
      activeModels: ["m-a"],
      scores: [
        { model: "m-a", run: row({ model: "m-a" }), previousAccuracy: null },
        { model: "m-old", run: row({ model: "m-old" }), previousAccuracy: null },
      ],
    });
    expect(html).toContain("흐린 줄은 지금 설정의 답 모델에 없는 모델입니다.");
    const trOf = (m: string) => html.split("<tr").find((t) => t.includes(`data-label="답 모델" class="break-words">${m}<`) && t.includes("마지막 실행")) ?? "";
    expect(trOf("m-old")).toMatch(/^ class="muted"/);
    expect(trOf("m-a")).not.toContain("muted");
  });

  it("설정의 모델이 비어 있으면 흐린 줄도 안내도 없다", () => {
    const html = render({ activeModels: [] });
    expect(html).not.toContain("흐린 줄은");
    expect(html).not.toMatch(/<tr class="muted"/);
  });

  it("자동 실행과 질문 세트 버전", () => {
    const html = render({ detail: detail({ trigger: "auto", questionSetVersion: 3 }) });
    expect(html).toContain("<dd class=\"break-words\">자동</dd>");
    expect(html).toContain("버전 3 · 33문항 · abcdef012345");
  });

  it("명령으로 돌린 실행에는 버전이 없다", () => {
    const html = render({ detail: detail({ trigger: "manual", questionSetVersion: null }) });
    expect(html).toContain("명령");
    expect(html).toContain("33문항 · abcdef012345");
    expect(html).not.toContain("버전");
  });

  it("중단된 실행은 이유를 같이 보인다", () => {
    const abandoned = row({ status: "abandoned", failure: "실행 폴더가 없어 이어 돌릴 수 없습니다.", accuracyText: null });
    const html = render({ list: { runs: [abandoned], page: 1, totalPages: 1, models: ["gpt-x"] } });
    expect(html).toContain("중단됨");
    expect(html).toContain("실행 폴더가 없어 이어 돌릴 수 없습니다.");
  });

  it("답이 - 인 줄이 있을 때만 안내한다", () => {
    const note = "답이 -인 줄은 답이 없었거나, 90일이 지나 비웠거나, 크기 한도 때문에 싣지 못한 것입니다.";
    expect(render({ detail: detail() })).toContain(note);
    const w = { qid: "q2", question: "롤백은?", armLabel: "원본", verdictLabel: "틀림", causeLabel: null, answer: "글" };
    expect(render({ detail: detail({ wrongAnswers: [w], wrongTotal: 1 }) })).not.toContain(note);
  });

  it("갈래: 실행 이력만 현재 쪽이고, 빈 화면에도 있다", () => {
    const html = render();
    expect(html.match(/aria-current="page"/g)?.length).toBeGreaterThanOrEqual(1);
    expect(html).toMatch(/aria-current="page"[^>]*>실행 이력</);
    expect(html).not.toMatch(/aria-current="page"[^>]*>실행 설정</);
    const empty = render({ spaces: [], space: null, scores: [], list: { runs: [], page: 1, totalPages: 1, models: [] } });
    expect(empty).toMatch(/aria-current="page"[^>]*>실행 이력</);
    expect(empty).toContain("정해진 시간에 알아서 돌리려면 실행 설정에서 자동 실행을 켜세요.");
  });
});
