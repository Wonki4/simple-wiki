import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatKstDay, formatKstTime } from "@/lib/kst";

describe("한국 시간 표시", () => {
  it("UTC로 저장한 때를 한국 날짜와 시각으로 보여 준다", () => {
    const evening = new Date("2026-12-28T09:48:30.000Z");
    expect([formatKstDay(evening), formatKstTime(evening)]).toEqual(["2026-12-28", "2026-12-28 18:48"]);
  });

  it("한국에서 오전 9시 전이면 UTC 날짜가 아니라 한국 날짜다", () => {
    const newYear = new Date("2026-12-31T15:00:00.000Z");
    expect([formatKstDay(newYear), formatKstTime(newYear)]).toEqual(["2027-01-01", "2027-01-01 00:00"]);
  });
});

// 화면마다 UTC 문자열을 직접 잘라 쓰다가 시각이 9시간 이르게 나왔다. 새 화면에서 되풀이되지 않게 막는다.
it("화면은 UTC 문자열을 잘라 날짜로 쓰지 않는다", () => {
  const root = path.resolve(__dirname, "../src");
  const screens = ["app", "components"].flatMap(dir =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .filter(file => file.endsWith(".tsx")).map(file => path.join(dir, file)));
  const cut = screens.flatMap(file => readFileSync(path.join(root, file), "utf8").split("\n")
    .flatMap((line, i) => /(toISOString\(\)|\biso|At)\.slice\(0, ?1[06]\)/.test(line) ? [`${file}:${i + 1}`] : []));
  expect(screens.length).toBeGreaterThan(0);
  expect(cut).toEqual([]);
});
