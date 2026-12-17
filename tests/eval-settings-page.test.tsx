import { readFileSync } from "node:fs";
import path from "node:path";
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
vi.mock("@/components/EvalQuestionSetForm", () => ({
  EvalQuestionSetForm: () => createElement("div", { "data-testid": "upload-form" }),
}));
vi.mock("@/actions/eval", () => ({
  saveSettingsAction: vi.fn(),
  saveScheduleAction: vi.fn(),
  uploadQuestionSetAction: vi.fn(),
}));
const access = vi.hoisted(() => ({ requireSession: vi.fn(), listReadableSpaces: vi.fn() }));
vi.mock("@/lib/access", () => access);
const data = vi.hoisted(() => ({ getEvalSettings: vi.fn(), listSchedules: vi.fn(), getEvalOverview: vi.fn() }));
vi.mock("@/lib/eval-settings", () => ({ getEvalSettings: data.getEvalSettings, listSchedules: data.listSchedules }));
vi.mock("@/lib/eval-overview", () => ({ getEvalOverview: data.getEvalOverview }));

import EvalSettingsPage from "@/app/eval/settings/page";
import { EvalSettings } from "@/components/EvalSettings";
import type { EvalOverview } from "@/lib/eval-overview";
import type { EvalSettingsValue, ScheduleRow } from "@/lib/eval-settings";

const settings: EvalSettingsValue = {
  autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 3, 5],
  models: ["m-a", "org/m b"], judgeModel: "judge-y", concurrency: 4,
};

function schedule(over: Partial<ScheduleRow> = {}): ScheduleRow {
  return {
    spaceId: "s1", spaceKey: "eng", spaceName: "엔지니어링",
    enabled: true, cadence: "daily", weekday: null,
    questionSet: { id: "q1", version: 2, questionCount: 33, sha256: "abc", createdAt: new Date("2026-12-16T15:30:00Z") },
    ...over,
  };
}

const overview: EvalOverview = {
  runner: { kind: "idle" },
  next: { kind: "off" },
  lastAuto: null,
  remaining: null,
};

type Props = Parameters<typeof EvalSettings>[0];
function render(over: Partial<Props> = {}): string {
  const props: Props = {
    settings,
    schedules: [schedule()],
    overview,
    timeZone: "Asia/Seoul",
    error: null,
    saved: false,
    ...over,
  };
  return renderToStaticMarkup(createElement(EvalSettings, props));
}

function inputs(html: string, name: string): string[] {
  return html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`, "g")) ?? [];
}

describe("EvalSettingsPage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("전체 관리자가 아니면 /denied로 보내고 아무것도 읽지 않는다", async () => {
    access.requireSession.mockResolvedValue({ isWikiAdmin: false });
    await expect(EvalSettingsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/denied");
    expect(data.getEvalSettings).not.toHaveBeenCalled();
    expect(data.listSchedules).not.toHaveBeenCalled();
    expect(data.getEvalOverview).not.toHaveBeenCalled();
  });

  it("관리자면 읽은 값과 주소의 error·saved로 그린다", async () => {
    access.requireSession.mockResolvedValue({ userId: "u1", groups: [], isWikiAdmin: true });
    access.listReadableSpaces.mockResolvedValue([]);
    data.getEvalSettings.mockResolvedValue({ ...settings, runnerSeenAt: null });
    data.listSchedules.mockResolvedValue([schedule()]);
    data.getEvalOverview.mockResolvedValue(overview);
    const page = await EvalSettingsPage({ searchParams: Promise.resolve({ error: "틀렸습니다.", saved: "1" }) });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("답변 측정");
    expect(html).toContain("LLM이 위키로 얼마나 정확히 답하는지 잰 기록입니다.");
    expect(html).toMatch(/role="alert"[^>]*>틀렸습니다\.</);
    expect(html).toMatch(/role="status"[^>]*>저장했습니다\.</);
    expect(html).toContain("엔지니어링");
  });
});

describe("EvalSettings", () => {
  it("설정 값이 폼에 들어 있다", () => {
    const html = render();
    expect(inputs(html, "windowStart")[0]).toContain('value="22:00"');
    expect(inputs(html, "windowEnd")[0]).toContain('value="06:00"');
    expect(inputs(html, "models")[0]).toContain('value="m-a, org/m b"');
    expect(inputs(html, "judgeModel")[0]).toContain('value="judge-y"');
    expect(inputs(html, "concurrency")[0]).toContain('value="4"');
    expect(inputs(html, "autoRun")[0]).toContain("checked");

    const days = inputs(html, "weekday");
    expect(days).toHaveLength(7);
    days.forEach((tag, i) => {
      expect(tag).toContain(`value="${i}"`);
      if ([1, 3, 5].includes(i)) expect(tag).toContain("checked");
      else expect(tag).not.toContain("checked");
    });
    for (const label of ["일", "월", "화", "수", "목", "금", "토"]) expect(html).toContain(`${label}</label>`);
  });

  it("꺼진 자동 실행과 빈 채점 모델", () => {
    const html = render({ settings: { ...settings, autoRun: false, judgeModel: null } });
    expect(inputs(html, "autoRun")[0]).not.toContain("checked");
    expect(inputs(html, "judgeModel")[0]).toContain('value=""');
  });

  it("상태의 네 가지 실행기 글", () => {
    const at = new Date("2026-12-17T14:59:00Z");
    expect(render({ overview: { ...overview, runner: { kind: "running", spaceName: "엔지니어링", model: "gpt-x", done: 3, total: 33 } } }))
      .toContain("도는 중: 엔지니어링 · gpt-x · 3/33");
    expect(render({ overview: { ...overview, runner: { kind: "idle" } } })).toContain("대기 중");
    expect(render({ overview: { ...overview, runner: { kind: "silent", lastSeenAt: at } } }))
      .toContain("응답 없음: 마지막 응답 2026-12-17 23:59");
    expect(render({ overview: { ...overview, runner: { kind: "silent", lastSeenAt: null } } }))
      .toContain("응답 없음: 아직 응답한 적이 없습니다");
  });

  it("다음 실행의 네 가지 글", () => {
    expect(render({ overview: { ...overview, next: { kind: "off" } } })).toContain("자동 실행이 꺼져 있습니다");
    expect(render({ overview: { ...overview, next: { kind: "inside", end: new Date("2026-12-17T21:00:00Z") } } }))
      .toContain("지금 시간대 안 (끝 2026-12-18 06:00)");
    expect(render({ overview: { ...overview, next: { kind: "at", start: new Date("2026-12-17T13:00:00Z") } } }))
      .toContain("<dd class=\"mb-2 break-words tabular-nums sm:mb-0\">2026-12-17 22:00</dd>");
    expect(render({ overview: { ...overview, next: { kind: "never" } } })).toContain("요일이나 시각이 정해지지 않았습니다");
  });

  it("마지막 자동 실행과 남은 일", () => {
    const none = render();
    expect(none).toContain(">없음<");
    expect(none).toMatch(/이번 시간대에 남은 일<\/dt><dd[^>]*>-<\/dd>/);

    const html = render({
      overview: {
        ...overview,
        remaining: 3,
        lastAuto: {
          id: "r9", spaceKey: "eng", spaceName: "엔지니어링", model: "gpt-x",
          startedAt: new Date("2026-12-17T13:05:00Z"), label: "도는 중 3/33",
        },
      },
    });
    expect(html).toContain('href="/eval?run=r9#run-detail"');
    expect(html).toContain("2026-12-17 22:05 · 엔지니어링 · gpt-x · 도는 중 3/33</a>");
    expect(html).toMatch(/이번 시간대에 남은 일<\/dt><dd[^>]*>3개<\/dd>/);
  });

  it("대상 스페이스 두 줄", () => {
    const html = render({
      schedules: [schedule(), schedule({ spaceId: "s2", spaceKey: "ops", spaceName: "운영", cadence: "weekly", weekday: 4, enabled: false })],
    });
    for (const id of ["s1", "s2"]) {
      expect(html.match(new RegExp(`form="schedule-${id}"`, "g"))).toHaveLength(2);
      expect(html).toContain(`<form id="schedule-${id}"`);
    }
    expect(html).toContain("버전 2 · 33문항 · 2026-12-17");
    // 주기는 고르기 하나: 매일 / 매주 일요일 … 매주 토요일. 요일만 따로 고르는 칸은 없다.
    const selects = html.match(/<select[^>]*>[\s\S]*?<\/select>/g) ?? [];
    expect(selects).toHaveLength(2);
    for (const select of selects) {
      expect(select).toContain('name="cadence"');
      expect(select.match(/<option /g)).toHaveLength(8);
      expect(select).toContain('<option value="daily"');
      for (const [i, day] of ["일", "월", "화", "수", "목", "금", "토"].entries()) {
        expect(select).toMatch(new RegExp(`<option value="weekly-${i}"[^>]*>매주 ${day}요일</option>`));
      }
    }
    expect(selects[0]).toContain('aria-label="엔지니어링 주기"');
    expect(selects[0]).toContain('<option value="daily" selected="">매일</option>');
    expect(selects[1]).toContain('aria-label="운영 주기"');
    expect(selects[1]).toContain('<option value="weekly-4" selected="">매주 목요일</option>');
    expect(html).not.toContain('name="weekday" form=');

    const table = html.slice(html.indexOf("<table"));
    const body = table.slice(table.indexOf("<tbody>"), table.indexOf("</tbody>"));
    const cells = body.match(/<td[^>]*>/g) ?? [];
    expect(cells).toHaveLength(10);
    for (const cell of cells) expect(cell).toContain("data-label=");
  });

  it("대상 스페이스가 없다", () => {
    const html = render({ schedules: [] });
    expect(html).toMatch(/<p class="muted[^"]*">질문 세트가 올라온 스페이스가 없습니다\. 아래에서 질문 세트를 올리세요\.<\/p>/);
    expect(html).not.toContain("<table");
  });

  it("error가 있으면 alert, saved면 status", () => {
    expect(render({ error: "실행 시간대의 시작과 끝이 같을 수 없습니다." }))
      .toMatch(/role="alert"[^>]*>실행 시간대의 시작과 끝이 같을 수 없습니다\.</);
    expect(render({ saved: true })).toMatch(/role="status"[^>]*>저장했습니다\.</);
    const plain = render();
    expect(plain).not.toContain('role="alert"');
    expect(plain).not.toContain('role="status"');
  });

  it("지금 돌리기가 어디에도 없고, 이 컴포넌트는 서버 컴포넌트다", () => {
    expect(render()).not.toContain("지금 돌리기");
    const source = readFileSync(path.resolve(__dirname, "../src/components/EvalSettings.tsx"), "utf8");
    expect(source).not.toContain("지금 돌리기");
    expect(source).not.toContain('"use client"');
  });

  it("갈래: aria-current는 실행 설정에만", () => {
    const html = render();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/<a href="\/eval\/settings" class="tab tab--active" aria-current="page">실행 설정<\/a>/);
    expect(html).toMatch(/<a href="\/eval" class="tab">실행 이력<\/a>/);
  });

  it("기준 시간대를 한 번만 밝힌다(실행 시간대 도움말)", () => {
    const html = render();
    expect(html.match(/시각은 Asia\/Seoul 기준입니다\./g)).toHaveLength(1);
    expect(html).toMatch(/<p id="eval-window-help" class="settings-help">끝이 시작보다 이르면 다음 날 끝납니다\. 시각은 Asia\/Seoul 기준입니다\.<\/p>/);
  });

  it("상태 목록은 좁은 화면에서 이름 위·값 아래로 쌓는다", () => {
    const html = render();
    expect(html).toContain('<dl class="mt-3 grid grid-cols-1 sm:grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">');
  });
});
