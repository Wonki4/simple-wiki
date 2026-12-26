import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _prefetch, ...rest }: { href: string; prefetch?: unknown; children?: unknown }) =>
    createElement("a", { href, ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
const m = vi.hoisted(() => ({ requireSpaceRole: vi.fn(), visibleReportWhere: vi.fn(), listReports: vi.fn() }));
vi.mock("@/lib/access", () => ({ requireSpaceRole: m.requireSpaceRole }));
vi.mock("@/lib/answer-report-read", () => ({ visibleReportWhere: m.visibleReportWhere, listReports: m.listReports }));
vi.mock("@/actions/answer-reports", () => ({ handleReportAction: vi.fn(), clearReportAction: vi.fn() }));

import AnswerReportsPage from "@/app/s/[spaceKey]/-/answer-reports/page";
import { AnswerReportList, reportStatus } from "@/components/AnswerReportList";
import type { ReportPage, ReportRow } from "@/lib/answer-report-read";

const HANDLE = "처리함으로 바꾸기";
const CLEAR = "내용 지우기";

function row(over: Partial<ReportRow> = {}): ReportRow {
  return {
    id: "r1", kind: "wrong", question: "숙박비 한도가 얼마야?", answer: "10만 원입니다.", correction: "12만 원으로 올랐어",
    // 서울에서는 12월 24일이다.
    createdAt: new Date("2026-12-23T15:30:00Z"),
    documents: [{ title: "출장비 규정", version: 3, currentVersion: 5, href: "/s/hr/doc/history/3" }],
    status: "open", handledByName: null, handledAt: null, cleared: false, ...over,
  };
}
const handled = { status: "done", handledByName: "김하늘", handledAt: new Date("2026-12-24T03:00:00Z") } as const;
const erased = { ...handled, cleared: true, question: "", answer: "", correction: null, documents: [] };

function data(rows: ReportRow[], over: Partial<ReportPage> = {}): ReportPage {
  return { rows, page: 1, totalPages: 1, counts: { open: 12, done: 34 }, ...over };
}
type Props = Parameters<typeof AnswerReportList>[0];
function render(rows: ReportRow[], over: Partial<Props> = {}): string {
  return renderToStaticMarkup(createElement(AnswerReportList, {
    data: data(rows), status: "open", spaceKey: "hr", canHandle: false, canManage: false, notice: null, timeZone: "Asia/Seoul", ...over,
  }));
}

describe("AnswerReportList", () => {
  it("읽기 권한자에게는 단추가 없고, 편집자는 처리만, 관리자는 둘 다 있다", () => {
    const buttons = (over: Partial<Props>) => {
      const html = render([row()], over);
      return [html.includes(HANDLE), html.includes(CLEAR)];
    };
    expect(buttons({})).toEqual([false, false]);
    expect(buttons({ canHandle: true })).toEqual([true, false]);
    expect(buttons({ canHandle: true, canManage: true })).toEqual([true, true]);
  });

  it("질문과 답을 글자 그대로 그린다", () => {
    const html = render([row({ answer: "<img src=x onerror=alert(1)> **굵게**" })]);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; **굵게**");
    expect(html).not.toContain("<img");
  });

  it("항목과 날짜, 그때 버전과 지금 버전을 보인다", () => {
    const html = render([row()]);
    for (const text of ["틀림", "숙박비 한도가 얼마야?", "2026-12-24", "맞다고 한 내용", "12만 원으로 올랐어", "답에 쓴 문서", "지금은 v5"]) {
      expect(html).toContain(text);
    }
    expect(html).toMatch(/<a[^>]*href="\/s\/hr\/doc\/history\/3"[^>]*>출장비 규정 v3<\/a>/);
    expect(render([row({ kind: "not_found" })])).toContain("못 찾음");
    const same = render([row({ documents: [{ title: "출장비 규정", version: 5, currentVersion: 5, href: "/x" }] })]);
    expect(same).not.toContain("지금은");
  });

  it("비어 있는 항목은 줄을 그리지 않고, 휴지통 문서는 링크 없이 알린다", () => {
    const html = render([row({ correction: null, documents: [] })]);
    for (const label of ["맞다고 한 내용", "답에 쓴 문서", "질문한 사람", "<dt>처리</dt>"]) expect(html).not.toContain(label);
    const trashed = render([row({ documents: [{ title: "옛 규정", version: 1, currentVersion: 2, href: null }] })]);
    expect(trashed).toContain("옛 규정 v1");
    expect(trashed).toContain("휴지통에 있음");
    expect(trashed).not.toMatch(/<a[^>]*>옛 규정/);
  });

  it("질문한 사람은 이름을 받았을 때만 보인다", () => {
    expect(render([row()], { canHandle: true })).not.toContain("질문한 사람");
    const html = render([row({ askerName: "이바다" })], { canHandle: true, canManage: true });
    expect(html).toContain("이바다");
    expect(html).toContain("관리자에게만 보입니다");
  });

  it("처리한 기록은 처리한 사람과 날짜가 나오고 처리 단추가 없다", () => {
    const html = render([row(handled)], { status: "done", canHandle: true, canManage: true });
    expect(html).toContain("김하늘 · 2026-12-24");
    expect(html).not.toContain(HANDLE);
    expect(html).toContain(CLEAR);
  });

  it("내용을 지운 기록은 그렇다고만 알리고 단추가 없다", () => {
    const html = render([row(erased)], { status: "done", canHandle: true, canManage: true });
    expect(html).toContain("내용을 지운 기록");
    expect(html).toContain("김하늘 · 2026-12-24");
    expect(html).not.toContain("<dt>답</dt>");
    expect(html).not.toContain("<button");
  });

  it("탭은 개수를 보이고 지금 탭을 알린다", () => {
    const html = render([row()], { status: "done" });
    expect(html).toMatch(/<a[^>]*href="\/s\/hr\/-\/answer-reports"[^>]*>처리 안 됨 ?<span[^>]*>12<\/span>/);
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>처리함 ?<span[^>]*>34<\/span>/);
  });

  it("기록이 없으면 없다고 알린다", () => {
    expect(render([])).toContain("아직 기록이 없습니다.");
    expect(render([row()])).not.toContain("아직 기록이 없습니다.");
  });

  it("쪽을 옮겨도 상태를 유지한다", () => {
    const html = render([row(handled)], { status: "done", data: data([row(handled)], { page: 2, totalPages: 3 }) });
    expect(html).toMatch(/<a[^>]*href="\/s\/hr\/-\/answer-reports\?status=done&amp;page=1"[^>]*>이전<\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/s\/hr\/-\/answer-reports\?status=done&amp;page=3"[^>]*>다음<\/a>/);
    expect(html).toContain("2 / 3 페이지");
    const first = render([row()], { data: data([row()], { totalPages: 2 }) });
    expect(first).toMatch(/href="\/s\/hr\/-\/answer-reports\?page=2"[^>]*>다음/);
    expect(first).not.toContain("이전");
  });

  it.each([
    ["handled", "처리했습니다.", "status"],
    ["cleared", "내용을 지웠습니다.", "status"],
    ["already", "다른 사람이 이미 처리했습니다.", "alert"],
    ["gone", "기록이 없거나 볼 수 없습니다.", "alert"],
  ])("알림 %s", (code, text, role) => {
    const html = render([row()], { notice: code });
    expect(html).toMatch(new RegExp(`role="${role}"[^>]*>${text}`));
    expect(html.includes("notice-warn")).toBe(role === "alert");
  });

  it.each(["x", "toString", "<b>"])("모르는 알림 %s는 그리지 않는다", (code) => {
    const html = render([row()], { notice: code });
    expect(html).not.toMatch(/role="(status|alert)"/);
  });

  it("reportStatus는 done만 done으로 본다", () => {
    expect(["done", "open", "x", undefined, ["done", "open"]].map(reportStatus)).toEqual(["done", "open", "open", "open", "open"]);
  });
});

describe("스페이스 화면", () => {
  const session = { userId: "u1", groups: [], isWikiAdmin: false };
  const where = { spaceId: "s1" };
  beforeEach(() => {
    vi.clearAllMocks();
    m.requireSpaceRole.mockResolvedValue({ session, space: { id: "s1", key: "hr", name: "인사" }, role: "viewer" });
    m.visibleReportWhere.mockResolvedValue(where);
    m.listReports.mockResolvedValue(data([row()]));
  });
  const open = async (searchParams: Record<string, string | string[]> = {}) => renderToStaticMarkup(
    await AnswerReportsPage({ params: Promise.resolve({ spaceKey: "hr" }), searchParams: Promise.resolve(searchParams) }),
  );

  it("볼 수 있는 기록의 조건을 넘기고, 이름은 관리자일 때만 부른다", async () => {
    for (const [role, showAsker] of [["viewer", false], ["editor", false], ["admin", true]] as const) {
      m.requireSpaceRole.mockResolvedValue({ session, space: { id: "s1", key: "hr", name: "인사" }, role });
      await open();
      expect(m.requireSpaceRole).toHaveBeenLastCalledWith("hr", "viewer");
      expect(m.visibleReportWhere).toHaveBeenLastCalledWith(session, "s1");
      expect(m.listReports).toHaveBeenLastCalledWith({ where, status: "open", page: 1, showAsker });
    }
  });

  it("이상한 상태와 쪽 번호로 열어도 첫 쪽을 보인다", async () => {
    for (const query of [{ status: "x", page: "0" }, { status: ["done", "open"], page: ["2", "3"] }, { page: "abc" }]) {
      await open(query as Record<string, string | string[]>);
      expect(m.listReports).toHaveBeenLastCalledWith({ where, status: "open", page: 1, showAsker: false });
    }
    await open({ status: "done", page: "3" });
    expect(m.listReports).toHaveBeenLastCalledWith({ where, status: "done", page: 3, showAsker: false });
  });

  it("제목과 설명이 있고, 스페이스 메뉴에서 지금 화면으로 표시된다", async () => {
    const html = await open();
    expect(html).toContain(">틀린 답·못 찾은 질문</h1>");
    expect(html).toContain("Claude가 틀리게 답했거나 답할 문서를 찾지 못한 질문입니다. 아는 내용이면 문서를 고치거나 새로 써 주세요.");
    expect(html).toMatch(/<a href="\/s\/hr\/-\/answer-reports" aria-current="page">틀린 답·못 찾은 질문/);
  });

  it("읽기 권한자가 받는 화면에 단추가 없다", async () => {
    const html = await open();
    expect(html).not.toContain(HANDLE);
    expect(html).not.toContain(CLEAR);
  });
});
