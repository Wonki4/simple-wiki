import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireSpaceRole: vi.fn(),
  visibleReportWhere: vi.fn(),
  handleReport: vi.fn(),
  clearReport: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/access", () => ({ requireSpaceRole: m.requireSpaceRole }));
vi.mock("@/lib/answer-report-read", () => ({ visibleReportWhere: m.visibleReportWhere }));
vi.mock("@/lib/answer-report-handle", () => ({ handleReport: m.handleReport, clearReport: m.clearReport }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));

import { clearReportAction, handleReportAction } from "@/actions/answer-reports";

const session = { userId: "u1", groups: [], isWikiAdmin: false };
const where = { spaceId: "s1", NOT: { readSpaceIds: { hasSome: ["s9"] } } };
const URL = "/s/hr/-/answer-reports";

beforeEach(() => {
  vi.clearAllMocks();
  m.requireSpaceRole.mockResolvedValue({ session, space: { id: "s1", key: "hr" }, role: "admin" });
  m.visibleReportWhere.mockResolvedValue(where);
  m.handleReport.mockResolvedValue("ok");
  m.clearReport.mockResolvedValue("ok");
});

describe.each([
  ["처리", handleReportAction, "editor", "handled", "handleReport"],
  ["내용 지우기", clearReportAction, "admin", "cleared", "clearReport"],
] as const)("%s", (_name, action, role, done, change) => {
  it("권한을 확인하고 볼 수 있는 기록의 조건을 그대로 넘긴다", async () => {
    await expect(action("hr", "r1")).rejects.toThrow(`redirect:${URL}?notice=${done}`);
    expect(m.requireSpaceRole).toHaveBeenCalledWith("hr", role);
    expect(m.visibleReportWhere).toHaveBeenCalledWith(session, "s1");
    expect(m[change]).toHaveBeenCalledTimes(1);
    expect(m[change]).toHaveBeenCalledWith(where, "r1", "u1", expect.any(Date));
    expect(m.revalidatePath).toHaveBeenCalledWith(URL);
  });

  it("권한이 없으면 아무것도 바꾸지 않는다", async () => {
    m.requireSpaceRole.mockRejectedValue(new Error("redirect:/denied"));
    await expect(action("hr", "r1")).rejects.toThrow("redirect:/denied");
    expect(m.handleReport).not.toHaveBeenCalled();
    expect(m.clearReport).not.toHaveBeenCalled();
  });

  // 액션의 인자는 브라우저가 보낸다. 글자가 아닌 것(예: Prisma 조건)이 조건문에 들어가면 다른 기록까지 바뀐다.
  it.each([[{ not: "" }], [["r1", "r2"]], [undefined]])("id가 글자가 아니면 아무것도 바꾸지 않는다: %j", async (id) => {
    await expect(action("hr", id as never)).rejects.toThrow(`redirect:${URL}?notice=gone`);
    expect(m.handleReport).not.toHaveBeenCalled();
    expect(m.clearReport).not.toHaveBeenCalled();
  });

  it.each(["already", "gone"])("결과가 %s이면 그대로 알린다", async (outcome) => {
    m[change].mockResolvedValue(outcome);
    await expect(action("hr", "r1")).rejects.toThrow(`redirect:${URL}?notice=${outcome}`);
  });
});
