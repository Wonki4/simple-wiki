import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetLocalTag, localCache } from "@/lib/local-cache";

let seq = 0;
// 테스트마다 새 저장소를 쓴다(저장소는 이름별로 프로세스에 하나다).
const fresh = (max = 10) => localCache<string>(`test-${++seq}`, max);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("만료 전에는 값을 다시 계산하지 않는다", async () => {
  const cached = fresh();
  const load = vi.fn().mockResolvedValueOnce("처음").mockResolvedValueOnce("다시");
  expect(await cached("k", [], load)).toBe("처음");
  vi.advanceTimersByTime(59_000);
  expect(await cached("k", [], load)).toBe("처음");
  expect(load).toHaveBeenCalledTimes(1);
});

// Next 데이터 캐시와 다른 점: 만료된 값을 한 번 더 돌려주지 않는다.
it("만료된 값은 돌려주지 않고 다시 계산한다", async () => {
  const cached = fresh();
  const load = vi.fn().mockResolvedValueOnce("옛 값").mockResolvedValueOnce("새 값");
  expect(await cached("k", [], load)).toBe("옛 값");
  vi.advanceTimersByTime(61_000);
  expect(await cached("k", [], load)).toBe("새 값");
});

it("태그를 지우면 그 태그가 붙은 값만 다시 계산한다", async () => {
  const cached = fresh();
  expect(await cached("a", ["space:1"], async () => "a1")).toBe("a1");
  expect(await cached("b", ["space:2"], async () => "b1")).toBe("b1");
  forgetLocalTag("space:1");
  expect(await cached("a", ["space:1"], async () => "a2")).toBe("a2");
  expect(await cached("b", ["space:2"], async () => "b2")).toBe("b1");
});

it("계산 중에 태그가 지워지면 그 결과를 남기지 않는다", async () => {
  const cached = fresh();
  let finish!: (value: string) => void;
  const slow = cached("k", ["t"], () => new Promise<string>(resolve => { finish = resolve; }));
  forgetLocalTag("t"); // 느린 조회가 쓰기 전의 DB를 읽었을 수 있다
  finish("쓰기 전 값");
  expect(await slow).toBe("쓰기 전 값");
  expect(await cached("k", ["t"], async () => "쓰기 뒤 값")).toBe("쓰기 뒤 값");
});

it("계산이 실패하면 다음 호출에서 다시 계산한다", async () => {
  const cached = fresh();
  await expect(cached("k", [], async () => { throw new Error("DB 끊김"); })).rejects.toThrow("DB 끊김");
  expect(await cached("k", [], async () => "복구")).toBe("복구");
});

it("개수 한도를 넘으면 가장 오래 안 쓴 값부터 버린다", async () => {
  const cached = fresh(2);
  await cached("a", [], async () => "a1");
  await cached("b", [], async () => "b1");
  await cached("a", [], async () => "a2"); // a를 다시 써서 b가 더 오래됐다
  await cached("c", [], async () => "c1");
  expect(await cached("a", [], async () => "a3")).toBe("a1");
  expect(await cached("b", [], async () => "b2")).toBe("b2");
});
