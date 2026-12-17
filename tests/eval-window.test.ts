import { describe, expect, it } from "vitest";
import { currentWindow, nextWindowStart, parseClock } from "@/lib/eval-window";

const KST = "Asia/Seoul";
const night = { windowStart: "22:00", windowEnd: "06:00", weekdays: [1, 2, 3, 4, 5] }; // 월~금에 시작
const at = (iso: string) => new Date(iso);

describe("parseClock", () => {
  it("HH:MM만 받는다", () => {
    expect(parseClock("22:00")).toEqual({ hour: 22, minute: 0 });
    expect(parseClock("00:05")).toEqual({ hour: 0, minute: 5 });
    for (const bad of ["24:00", "9:00", "09:60", "0900", "", " 09:00"]) expect(parseClock(bad)).toBeNull();
  });
});

describe("currentWindow", () => {
  it("자정을 넘는 시간대: 금요일 밤에 시작해 토요일 새벽에 있다", () => {
    // 2026-12-19(토) 00:30 KST. 시간대는 12-18(금) 22:00 ~ 12-19 06:00 KST
    expect(currentWindow(at("2026-12-18T15:30:00Z"), KST, night)).toEqual({
      start: at("2026-12-18T13:00:00Z"), end: at("2026-12-18T21:00:00Z"), weekday: 5,
    });
  });
  it("요일은 시작한 날로 본다: 토요일 밤에 시작한 시간대는 꺼져 있다", () => {
    expect(currentWindow(at("2026-12-19T15:30:00Z"), KST, night)).toBeNull(); // 12-20(일) 00:30 KST
  });
  it("시작 1초 전은 밖이고, 끝 시각은 밖이다", () => {
    expect(currentWindow(at("2026-12-18T12:59:59Z"), KST, night)).toBeNull();
    expect(currentWindow(at("2026-12-18T13:00:00Z"), KST, night)?.weekday).toBe(5);
    expect(currentWindow(at("2026-12-18T21:00:00Z"), KST, night)).toBeNull();
  });
  it("같은 날 끝나는 시간대", () => {
    const day = { windowStart: "09:00", windowEnd: "17:00", weekdays: [0, 1, 2, 3, 4, 5, 6] };
    expect(currentWindow(at("2026-12-17T10:00:00Z"), "UTC", day)).toEqual({
      start: at("2026-12-17T09:00:00Z"), end: at("2026-12-17T17:00:00Z"), weekday: 4,
    });
  });
  it("서버 시계의 날짜가 아니라 기준 시간대의 날짜로 요일을 센다", () => {
    // UTC로는 12-16(수) 17:00, KST로는 12-17(목) 02:00
    const thu = { windowStart: "01:00", windowEnd: "05:00", weekdays: [4] };
    expect(currentWindow(at("2026-12-16T17:00:00Z"), KST, thu)).toEqual({
      start: at("2026-12-16T16:00:00Z"), end: at("2026-12-16T20:00:00Z"), weekday: 4,
    });
  });
  it("서머타임이 바뀌는 밤에도 벽시계 시각을 따른다", () => {
    // 뉴욕 2026-03-07(토) 22:00 EST ~ 03-08(일) 06:00 EDT
    const sat = { windowStart: "22:00", windowEnd: "06:00", weekdays: [6] };
    expect(currentWindow(at("2026-03-08T07:30:00Z"), "America/New_York", sat)).toEqual({
      start: at("2026-03-08T03:00:00Z"), end: at("2026-03-08T10:00:00Z"), weekday: 6,
    });
  });
  it("시작과 끝이 같거나, 시각이 틀렸거나, 요일이 없으면 시간대가 없다", () => {
    const now = at("2026-12-18T15:30:00Z");
    expect(currentWindow(now, KST, { ...night, windowEnd: "22:00" })).toBeNull();
    expect(currentWindow(now, KST, { ...night, windowStart: "25:00" })).toBeNull();
    expect(currentWindow(now, KST, { ...night, weekdays: [] })).toBeNull();
    expect(nextWindowStart(now, KST, { ...night, windowEnd: "22:00" })).toBeNull();
    expect(nextWindowStart(now, KST, { ...night, weekdays: [] })).toBeNull();
  });
});

describe("nextWindowStart", () => {
  it("오늘 밤 시작이 아직 안 왔으면 그 시각", () => {
    expect(nextWindowStart(at("2026-12-18T12:59:59Z"), KST, night)).toEqual(at("2026-12-18T13:00:00Z"));
  });
  it("시간대 안에서는 그다음 시간대의 시작. 꺼진 요일은 건너뛴다", () => {
    // 금요일 밤 시간대 안 → 토·일은 꺼져 있으니 12-21(월) 22:00 KST
    expect(nextWindowStart(at("2026-12-18T15:30:00Z"), KST, night)).toEqual(at("2026-12-21T13:00:00Z"));
  });
});
