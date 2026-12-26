import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPORT_BODY_LIMIT } from "@/lib/answer-report-input";
import { POST } from "@/app/api/answer-reports/route";

const m = vi.hoisted(() => ({ resolveApiActor: vi.fn(), rateLimitResponse: vi.fn(), saveAnswerReport: vi.fn() }));
vi.mock("@/lib/api-auth", () => ({ resolveApiActor: m.resolveApiActor, rateLimitResponse: m.rateLimitResponse }));
vi.mock("@/lib/answer-report-write", () => ({ saveAnswerReport: m.saveAnswerReport }));

const reader = {
  userId: "u1", groups: [], isWikiAdmin: false, via: "token", tokenName: "t", tokenId: "t",
  tokenScope: { readOnly: true, spaceId: null },
};
const body = { kind: "wrong", question: "숙박비 질문", answer: "10만 원", documents: [] };
const MESSAGE = "기록했습니다. 사용자에게 한 줄로 알리세요.";

function send(payload: unknown) {
  return POST(new NextRequest("http://localhost/api/answer-reports", {
    method: "POST", body: typeof payload === "string" ? payload : JSON.stringify(payload),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.resolveApiActor.mockResolvedValue(reader);
  m.rateLimitResponse.mockReturnValue(null);
  m.saveAnswerReport.mockResolvedValue({ ok: true, id: "r1", status: "recorded" });
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/answer-reports", () => {
  it("로그인하지 않았으면 401이고 저장하지 않는다", async () => {
    m.resolveApiActor.mockResolvedValue(null);
    const res = await send(body);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "인증이 필요합니다." });
    expect(m.saveAnswerReport).not.toHaveBeenCalled();
  });

  it("요청 제한 응답을 그대로 돌려준다", async () => {
    const limited = Response.json({ error: "천천히" }, { status: 429 });
    m.rateLimitResponse.mockReturnValue(limited);
    expect(await send(body)).toBe(limited);
    expect(m.saveAnswerReport).not.toHaveBeenCalled();
  });

  it("읽기 전용 토큰도 저장까지 가고, 새 기록은 201이다", async () => {
    const res = await send(body);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "r1", status: "recorded", message: MESSAGE });
    const [actor, input, now] = m.saveAnswerReport.mock.calls[0];
    expect(actor).toBe(reader);
    expect(input).toEqual({ ...body, space: null, correction: null });
    expect(now).toBeInstanceOf(Date);
  });

  it("앞 기록에 더했으면 200이다", async () => {
    m.saveAnswerReport.mockResolvedValue({ ok: true, id: "r1", status: "updated" });
    const res = await send(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "r1", status: "updated", message: MESSAGE });
  });

  it.each([
    ["JSON이 아님", "{", 400],
    ["너무 큼", JSON.stringify({ ...body, answer: "a".repeat(REPORT_BODY_LIMIT) }), 413],
    ["검증 실패", { ...body, kind: "bad" }, 400],
  ])("%s이면 저장하지 않는다", async (_name, payload, status) => {
    const res = await send(payload);
    expect(res.status).toBe(status);
    expect(typeof (await res.json()).error).toBe("string");
    expect(m.saveAnswerReport).not.toHaveBeenCalled();
  });

  it("저장 거절의 상태와 이유를 돌려준다", async () => {
    const invalidDocuments = [{ space: "hr", slug: "x", version: null, reason: "문서를 찾을 수 없습니다." }];
    m.saveAnswerReport.mockResolvedValue({ ok: false, status: 400, error: "답에 쓴 문서 목록에 고칠 것이 있습니다.", invalidDocuments });
    const bad = await send(body);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "답에 쓴 문서 목록에 고칠 것이 있습니다.", invalidDocuments });

    m.saveAnswerReport.mockResolvedValue({ ok: false, status: 404, error: "스페이스가 없습니다." });
    const missing = await send(body);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "스페이스가 없습니다." });
  });

  it("알 수 없는 오류의 로그에 질문이 남지 않는다", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    m.saveAnswerReport.mockRejectedValue(new Error("숙박비 질문"));
    const res = await send(body);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "저장하지 못했습니다." });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0].map(String).join(" ")).toContain("[answer-reports]");
    expect(log.mock.calls[0].map(String).join(" ")).not.toContain("숙박비");
  });
});
