import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  saveEvalSettings: vi.fn(),
  saveSchedule: vi.fn(),
  saveQuestionSet: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/access", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/eval-settings", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/eval-settings")>();
  return {
    ...real,
    saveEvalSettings: mocks.saveEvalSettings,
    saveSchedule: mocks.saveSchedule,
    saveQuestionSet: mocks.saveQuestionSet,
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { saveScheduleAction, saveSettingsAction, uploadQuestionSetAction } from "@/actions/eval";
import { QUESTION_SET_MAX_BYTES } from "@/lib/eval-question-set";

const admin = { userId: "u1", groups: [], isWikiAdmin: true };

function settingsForm(over: Record<string, string> = {}, weekdays = ["1", "3"]) {
  const form = new FormData();
  const fields = { autoRun: "on", windowStart: "22:00", windowEnd: "06:00", models: "m-a, org/m b", judgeModel: "", concurrency: "4", ...over };
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  for (const d of weekdays) form.append("weekday", d);
  return form;
}

function scheduleForm() {
  const form = new FormData();
  form.set("cadence", "weekly-2");
  form.set("enabled", "on");
  return form;
}

function uploadForm(spaceKey: string, file?: File) {
  const form = new FormData();
  form.set("spaceKey", spaceKey);
  if (file) form.set("file", file);
  return form;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue(admin);
});

describe("전체 관리자만", () => {
  it("관리자가 아니면 세 액션 모두 /denied로 보내고 아무것도 저장하지 않는다", async () => {
    mocks.requireSession.mockResolvedValue({ ...admin, isWikiAdmin: false });
    await expect(saveSettingsAction(settingsForm())).rejects.toThrow("redirect:/denied");
    await expect(saveScheduleAction("s1", scheduleForm())).rejects.toThrow("redirect:/denied");
    await expect(uploadQuestionSetAction({}, uploadForm("eng", new File(["{}"], "q.json")))).rejects.toThrow("redirect:/denied");
    expect(mocks.saveEvalSettings).not.toHaveBeenCalled();
    expect(mocks.saveSchedule).not.toHaveBeenCalled();
    expect(mocks.saveQuestionSet).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("saveSettingsAction", () => {
  it("틀린 폼이면 오류를 달고 돌려보내고 저장하지 않는다", async () => {
    await expect(saveSettingsAction(settingsForm({ windowEnd: "22:00" }))).rejects.toThrow(
      "redirect:/eval/settings?error=" + encodeURIComponent("실행 시간대의 시작과 끝이 같을 수 없습니다."),
    );
    expect(mocks.saveEvalSettings).not.toHaveBeenCalled();
  });

  it("맞는 폼이면 읽은 값으로 한 번 저장하고 저장했다고 돌려보낸다", async () => {
    await expect(saveSettingsAction(settingsForm())).rejects.toThrow("redirect:/eval/settings?saved=1");
    expect(mocks.saveEvalSettings).toHaveBeenCalledTimes(1);
    expect(mocks.saveEvalSettings).toHaveBeenCalledWith({
      autoRun: true, windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 3],
      models: ["m-a", "org/m b"], judgeModel: null, concurrency: 4,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/eval/settings");
  });
});

describe("saveScheduleAction", () => {
  it("틀린 폼이면 오류를 달고 돌려보내고 저장하지 않는다", async () => {
    const form = scheduleForm();
    form.set("cadence", "monthly");
    await expect(saveScheduleAction("s1", form)).rejects.toThrow(
      "redirect:/eval/settings?error=" + encodeURIComponent("주기는 매일 또는 매주여야 합니다."),
    );
    expect(mocks.saveSchedule).not.toHaveBeenCalled();
  });

  it("질문 세트가 없는 스페이스면 오류를 달고 돌려보낸다", async () => {
    mocks.saveSchedule.mockResolvedValue(false);
    await expect(saveScheduleAction("s1", scheduleForm())).rejects.toThrow(
      "redirect:/eval/settings?error=" + encodeURIComponent("질문 세트가 올라온 스페이스만 정할 수 있습니다."),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("저장하면 저장 알림이 있는 화면 맨 위로 돌려보낸다", async () => {
    mocks.saveSchedule.mockResolvedValue(true);
    const thrown = await saveScheduleAction("s1", scheduleForm()).catch((e: Error) => e.message);
    expect(thrown).toBe("redirect:/eval/settings?saved=1");
    expect(mocks.saveSchedule).toHaveBeenCalledWith("s1", { enabled: true, cadence: "weekly", weekday: 2 });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/eval/settings");
  });
});

describe("uploadQuestionSetAction", () => {
  it("스페이스 키가 비면 적으라고 한다", async () => {
    expect(await uploadQuestionSetAction({}, uploadForm("  ", new File(["{}"], "q.json"))))
      .toEqual({ errors: ["스페이스 키를 적으세요."] });
    expect(mocks.saveQuestionSet).not.toHaveBeenCalled();
  });

  it("파일이 없거나 비면 고르라고 한다", async () => {
    expect(await uploadQuestionSetAction({}, uploadForm("eng"))).toEqual({ errors: ["질문 파일을 고르세요."], spaceKey: "eng" });
    expect(await uploadQuestionSetAction({}, uploadForm("eng", new File([], "q.json"))))
      .toEqual({ errors: ["질문 파일을 고르세요."], spaceKey: "eng" });
    expect(mocks.saveQuestionSet).not.toHaveBeenCalled();
  });

  it("너무 큰 파일은 읽지 않고 거절한다", async () => {
    const big = new File(["x".repeat(QUESTION_SET_MAX_BYTES + 1)], "q.json");
    const text = vi.spyOn(big, "text");
    expect(await uploadQuestionSetAction({}, uploadForm("eng", big)))
      .toEqual({ errors: ["질문 파일이 너무 큽니다(800KB까지)."], spaceKey: "eng" });
    expect(text).not.toHaveBeenCalled();
    expect(mocks.saveQuestionSet).not.toHaveBeenCalled();
  });

  it("이유가 20개를 넘으면 앞의 20개와 나머지 수를 준다", async () => {
    const reasons = Array.from({ length: 25 }, (_, i) => `이유 ${i + 1}`);
    mocks.saveQuestionSet.mockResolvedValue({ ok: false, errors: reasons });
    const state = await uploadQuestionSetAction({}, uploadForm("eng", new File(["{}"], "q.json")));
    expect(state.errors).toHaveLength(21);
    expect(state.errors?.slice(0, 20)).toEqual(reasons.slice(0, 20));
    expect(state.errors?.[20]).toBe("외 5건");
    expect(state.spaceKey).toBe("eng");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("20개 이하의 이유는 그대로 주고, 적었던 스페이스 키를 돌려준다(입력 칸이 비지 않게)", async () => {
    mocks.saveQuestionSet.mockResolvedValue({ ok: false, errors: ["스페이스가 없습니다: nope"] });
    expect(await uploadQuestionSetAction({}, uploadForm(" nope ", new File(["{}"], "q.json"))))
      .toEqual({ errors: ["스페이스가 없습니다: nope"], spaceKey: "nope" });
  });

  it("올리면 버전과 문항 수를 알리고 받은 글자를 그대로 넘긴다", async () => {
    const content = '{"space":"release-lab","questions":["한글 질문"]}';
    mocks.saveQuestionSet.mockResolvedValue({ ok: true, version: 2, questionCount: 33 });
    const state = await uploadQuestionSetAction({}, uploadForm(" release-lab ", new File([content], "q.json")));
    expect(state).toEqual({ done: "release-lab 질문 세트 버전 2를 올렸습니다(33문항)." });
    expect(mocks.saveQuestionSet).toHaveBeenCalledWith({ spaceKey: "release-lab", text: content, byUserId: "u1" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/eval/settings");
  });

  it("버전 숫자의 받침에 맞춰 을/를을 붙인다", async () => {
    mocks.saveQuestionSet.mockResolvedValue({ ok: true, version: 1, questionCount: 5 });
    expect((await uploadQuestionSetAction({}, uploadForm("eng", new File(["{}"], "q.json")))).done)
      .toBe("eng 질문 세트 버전 1을 올렸습니다(5문항).");
    mocks.saveQuestionSet.mockResolvedValue({ ok: true, version: 10, questionCount: 5 });
    expect((await uploadQuestionSetAction({}, uploadForm("eng", new File(["{}"], "q.json")))).done)
      .toBe("eng 질문 세트 버전 10을 올렸습니다(5문항).");
  });
});
