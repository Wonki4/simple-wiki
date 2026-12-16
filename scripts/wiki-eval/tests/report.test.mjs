import { test } from "node:test";
import assert from "node:assert/strict";
import { renderScoreboard, renderReport, scoreboardView } from "../lib/report.mjs";
import { percentInterval, wilson } from "../lib/stats.mjs";

const acc = (k, n) => ({ k, n, lo: wilson(k, n)?.lo ?? null, hi: wilson(k, n)?.hi ?? null });
const entry = (over = {}) => ({
  accuracy: acc(20, 24), incomplete: 2, answered: { k: 23, n: 24 }, absentCorrect: { k: 5, n: 6 },
  failed: 0, infra: 0, unjudged: 0, firstPick: null, callsPerQuestion: 6.2, ...over,
});

function fixture(over = {}) {
  return {
    space: "release-lab", model: "m", judgeModel: "j", runId: "r",
    counts: { total: 30, answer: 24, absent: 6, holdout: 6 },
    removed: { missing: [], changed: [] },
    arms: {
      source: entry(),
      wiki: entry({ accuracy: acc(12, 24), firstPick: { k: 10, n: 24 }, callsPerQuestion: 3 }),
      "wiki-first": entry({
        accuracy: acc(18, 24), firstPick: { k: 20, n: 24 }, callsPerQuestion: 4.5,
        paths: { wiki: { accuracy: acc(10, 12) }, source: { accuracy: acc(8, 12) } },
      }),
    },
    holdout: {
      source: { accuracy: acc(3, 6), answered: { k: 6, n: 6 }, absentCorrect: { k: 0, n: 0 } },
      wiki: { accuracy: acc(2, 6), answered: { k: 5, n: 6 }, absentCorrect: { k: 0, n: 0 } },
      "wiki-first": { accuracy: acc(4, 6), answered: { k: 6, n: 6 }, absentCorrect: { k: 1, n: 1 } },
    },
    stale: { questionIds: ["q1", "q2", "q3"], arms: { source: { k: 3, n: 3 }, wiki: { k: 0, n: 3 }, "wiki-first": { k: 1, n: 3, viaSource: 1 } } },
    causes: {
      source: { not_found: 0, stopped_at_wiki: 0, stopped_at_stale_wiki: 0, read_source: 0, failed: 0 },
      wiki: { not_found: 0, stopped_at_wiki: 0, stopped_at_stale_wiki: 0, read_source: 0, failed: 0 },
      "wiki-first": { not_found: 1, stopped_at_wiki: 1, stopped_at_stale_wiki: 1, read_source: 0, failed: 0 },
    },
    wrong: [],
    contextOverflow: { count: 0, largest: null },
    ...over,
  };
}

test("점수표가 설계의 예와 같은 줄을 찍는다", () => {
  const out = renderScoreboard(fixture());
  assert.match(out, /^스페이스 release-lab · 모델 m · 채점 j$/m);
  assert.match(out, /^질문 30개\(답 있음 24, 답 없음 6\) · 그중 보류 문항 6개$/m);
  assert.match(out, /^뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0$/m);
  assert.match(out, /^원문만\s+83\.3% 20\/24 \(64~94%\)\s+2\s+23\/24\s+5\/6\s+-\s+6\.2\s+0\s+0$/m);
  assert.match(out, /^위키만\s+50\.0% 12\/24 \(31~69%\)\s+2\s+23\/24\s+5\/6\s+10\/24\s+3\.0\s+0\s+0$/m);
  assert.match(out, /^  위키에서 답함\s+/m);
  assert.match(out, /^  원문까지 감\s+/m);
  assert.match(out, /^뒤처진 위키 질문만: 원문만 3\/3 · 위키만 0\/3 · 위키 먼저 1\/3\(원문까지 감 1\)$/m);
  assert.match(out, /^틀린 답의 원인\(위키 먼저\): 못 찾음 1 · 위키에서 멈춤 2\(뒤처진 위키 1\) · 원문을 읽고도 틀림 0 · 실패 0$/m);
  assert.match(out, /^보류 문항만\(위키 먼저\): 정확도 66\.7% 4\/6 \(29~91%\) · 답한 비율 6\/6 · 없음 판별 1\/1$/m);
  assert.ok(out.endsWith("\n") && !out.endsWith("\n\n"));
  assert.ok(out.split("\n").every((l) => l === l.trimEnd()));
});

test("열 머리와 경로 줄", () => {
  const lines = renderScoreboard(fixture()).split("\n");
  assert.match(lines.find((l) => l.startsWith("방식")), /^방식\s+정확도 \(95% 구간\)\s+불완전\s+답한 비율\s+없음 판별\s+첫 선택\s+호출\/질문\s+실패\s+기반 오류$/);
  const i = lines.findIndex((l) => l.startsWith("위키 먼저"));
  assert.match(lines[i + 1], /^  위키에서 답함\s+83\.3% 10\/12 \(55~96%\)$/);
  assert.match(lines[i + 2], /^  원문까지 감\s+66\.7% 8\/12 \(39~87%\)$/);
});

test("분모가 0인 칸은 -이다", () => {
  const s = fixture();
  s.arms.source.accuracy = acc(0, 0);
  s.arms.source.answered = { k: 0, n: 0 };
  s.arms.source.callsPerQuestion = null;
  const out = renderScoreboard(s);
  assert.match(out, /^원문만\s+-\s+2\s+-\s+5\/6\s+-\s+-\s+0\s+0$/m);
});

test("보류 문항이 없으면 없음", () => {
  const s = fixture();
  s.counts.holdout = 0;
  assert.match(renderScoreboard(s), /^보류 문항만: 없음$/m);
});

test("뺀 질문의 id 목록이 아래에 나온다", () => {
  const s = fixture({ removed: { missing: [{ id: "q3", slug: "a-b" }], changed: [{ id: "q7", slug: "c", version: 2, currentVersion: 3 }] } });
  const out = renderScoreboard(s);
  assert.match(out, /^뺀 질문: 근거 원문이 없어짐 1 · 근거 원문이 바뀜 1$/m);
  assert.match(out, /^  없어짐: q3 \(a-b\)$/m);
  assert.match(out, /^  바뀜: q7 \(c, 적힌 버전 2 → 현재 3\)$/m);
});

test("뒤처진 위키 질문이 없으면 없음", () => {
  const s = fixture();
  s.stale = { questionIds: [], arms: { source: { k: 0, n: 0 }, wiki: { k: 0, n: 0 }, "wiki-first": { k: 0, n: 0, viaSource: 0 } } };
  assert.match(renderScoreboard(s), /^뒤처진 위키 질문만: 없음$/m);
});

test("컨텍스트 초과 줄", () => {
  const s = fixture({ contextOverflow: { count: 1, largest: { name: "list_pages", chars: 182340 } } });
  assert.match(renderScoreboard(s), /^컨텍스트 초과 1건 · 가장 컸던 도구 응답: list_pages 182340자$/m);
  assert.doesNotMatch(renderScoreboard(fixture()), /컨텍스트 초과/);
});

test("채점 실패가 있으면 한 줄로 알린다", () => {
  const s = fixture();
  s.arms.source.unjudged = 1;
  s.arms["wiki-first"].unjudged = 2;
  assert.match(renderScoreboard(s), /^채점 실패: 원문만 1 · 위키 먼저 2$/m);
  assert.doesNotMatch(renderScoreboard(fixture()), /채점 실패/);
});

test("위키 먼저가 없으면 마지막 방식으로 보류·원인 줄을 찍는다", () => {
  const s = fixture();
  delete s.arms["wiki-first"]; delete s.holdout["wiki-first"]; delete s.causes["wiki-first"];
  delete s.stale.arms["wiki-first"];
  const out = renderScoreboard(s);
  assert.match(out, /^보류 문항만\(위키만\): /m);
  assert.match(out, /^틀린 답의 원인\(위키만\): /m);
  assert.doesNotMatch(out, /^위키 먼저/m);
  assert.doesNotMatch(out, /위키에서 답함/);
});

test("아직 풀지 않은 것이 있다는 경고는 pending이 있을 때만 붙는다", () => {
  const warn = "주의: (질문, 방식) 4개를 아직 풀지 않았습니다.";
  const s = fixture({ pending: 4 });
  assert.ok(renderScoreboard(s).startsWith(`${warn}\n\n스페이스`));
  assert.ok(renderReport(s, []).startsWith(`${warn}\n\n# 위키 답변 측정`));
  assert.equal(renderReport(s, []).split(warn).length, 2);
  for (const p of [0, undefined]) {
    const t = fixture(p === undefined ? {} : { pending: p });
    assert.doesNotMatch(renderScoreboard(t), /주의/);
    assert.doesNotMatch(renderReport(t, []), /주의/);
  }
});

test("보고서는 틀린 답 표를 붙인다", () => {
  const out = renderReport(fixture(), [
    { qid: "q1", arm: "wiki-first", verdict: "wrong", cause: "stopped_at_wiki", answer: "첫 줄\n둘째 | 줄" },
    { qid: "q2", arm: "source", verdict: "fabricated", cause: null, answer: undefined },
    { qid: "q3", arm: "wiki", verdict: "failed", cause: "failed", answer: "x" },
  ]);
  assert.match(out, /^# 위키 답변 측정$/m);
  assert.match(out, /^```$/m);
  assert.ok(out.includes(renderScoreboard(fixture())));
  assert.match(out, /^## 틀린 답$/m);
  assert.match(out, /^\| 질문 \| 방식 \| 판정 \| 원인 \| 답 \|$/m);
  assert.match(out, /^\| q1 \| 위키 먼저 \| 오답 \| 위키에서 멈춤 \| 첫 줄 둘째 \\\| 줄 \|$/m);
  assert.match(out, /^\| q2 \| 원문만 \| 지어냄 \| - \| - \|$/m);
  assert.match(out, /^\| q3 \| 위키만 \| 실패 \| 실패 \| x \|$/m);
  assert.ok(out.endsWith("\n") && !out.endsWith("\n\n"));
});

test("틀린 답이 없으면 없음", () => {
  const out = renderReport(fixture(), []);
  assert.match(out, /^## 틀린 답\n\n없음\n$/m);
  assert.doesNotMatch(out, /\| 질문 \|/);
});

test("판정 이름은 한국어로 찍는다", () => {
  const verdicts = { correct: "정답", incomplete: "불완전", wrong: "오답", declined: "답 안 함", absent_correct: "없음 정답", fabricated: "지어냄", failed: "실패", infra: "기반 오류", unjudged: "채점 실패" };
  const rows = Object.keys(verdicts).map((verdict, i) => ({ qid: `q${i}`, arm: "source", verdict, cause: null, answer: "a" }));
  const out = renderReport(fixture(), rows);
  for (const [v, ko] of Object.entries(verdicts)) assert.ok(out.includes(`| ${ko} |`), v);
});

const WIDE = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]];
const displayWidth = (s) => [...s].reduce((w, ch) => w + (WIDE.some(([a, b]) => ch.codePointAt(0) >= a && ch.codePointAt(0) <= b) ? 2 : 1), 0);
const columnStarts = (line) => [...line.matchAll(/\S+(?: \S+)*/g)].map((m) => displayWidth(line.slice(0, m.index)));

test("표의 열이 표시 폭 기준으로 같은 위치에서 시작한다", () => {
  const lines = renderScoreboard(fixture()).split("\n");
  const h = lines.findIndex((l) => l.startsWith("방식"));
  const header = columnStarts(lines[h]);
  assert.equal(header.length, 9);
  for (const i of [1, 2, 3]) assert.deepEqual(columnStarts(lines[h + i]), header, lines[h + i]);
  const path = [lines[h + 4], lines[h + 5]].map(columnStarts);
  for (const p of path) { assert.equal(p.length, 2); assert.equal(p[1], header[1]); }
  // 첫 열은 "  위키에서 답함"이 들어갈 만큼 넓다
  assert.ok(header[1] >= displayWidth("  위키에서 답함") + 2);
});

test("구간은 바깥쪽으로 반올림한다: 아래는 내림, 위는 올림", () => {
  const out = renderScoreboard(fixture({ arms: { source: entry({ accuracy: acc(2970, 3000) }) } }));
  assert.match(out, /^원문만\s+99\.0% 2970\/3000 \(98~100%\)/m);
  assert.equal(percentInterval(0.98576, 0.992986), "98~100%");
  assert.equal(percentInterval(0.299988, 0.903231), "29~91%");
  assert.equal(percentInterval(0, 1), "0~100%");
  assert.equal(percentInterval(-0.001, 1.0000000001), "0~100%");
  assert.equal(percentInterval(0.5, 0.5), "50~50%");
});

test("화면용 점수표는 터미널 점수표와 같은 글자를 낸다", () => {
  const s = fixture({ wrong: [
    { qid: "q9", arm: "wiki-first", verdict: "fabricated", cause: null, holdout: false },
    { qid: "q9", arm: "wiki", verdict: "fabricated", cause: null, holdout: false },
    { qid: "q1", arm: "wiki-first", verdict: "wrong", cause: "not_found", holdout: false },
  ] });
  const v = scoreboardView(s);
  assert.equal(v.warning, null);
  assert.equal(v.title, "스페이스 release-lab · 모델 m · 채점 j");
  assert.equal(v.counts, "질문 30개(답 있음 24, 답 없음 6) · 그중 보류 문항 6개");
  assert.deepEqual(v.removed, ["뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0"]);
  assert.deepEqual(v.columns, ["방식", "정확도 (95% 구간)", "불완전", "답한 비율", "없음 판별", "첫 선택", "호출/질문", "실패", "기반 오류"]);
  assert.deepEqual(v.rows[0], { sub: false, cells: ["원문만", "83.3% 20/24 (64~94%)", "2", "23/24", "5/6", "-", "6.2", "0", "0"] });
  assert.deepEqual(v.rows.slice(-2), [
    { sub: true, cells: ["위키에서 답함", "83.3% 10/12 (55~96%)"] },
    { sub: true, cells: ["원문까지 감", "66.7% 8/12 (39~87%)"] },
  ]);
  assert.deepEqual(v.list, { arm: "wiki-first", label: "위키 먼저", accuracy: v.rows[2].cells[1], k: 18, n: 24, fabricated: 1 });
  assert.equal(v.notes.length, 3);
  const out = renderScoreboard(s);
  for (const line of [v.title, v.counts, ...v.removed, ...v.notes]) assert.ok(out.includes(`${line}\n`), line);
});

test("화면용 점수표: 덜 푼 실행, 위키 먼저가 없는 실행, 방식이 없는 실행", () => {
  assert.equal(scoreboardView(fixture({ pending: 2 })).warning, "주의: (질문, 방식) 2개를 아직 풀지 않았습니다.");
  const s = fixture();
  delete s.arms["wiki-first"];
  assert.equal(scoreboardView(s).list.arm, "wiki");
  assert.equal(scoreboardView(fixture({ arms: {}, stale: { questionIds: [], arms: {} } })).list, null);
});

test("뺀 질문이 많으면 한 줄이 500자를 넘지만 서버가 받는 한도 안이다", () => {
  const changed = Array.from({ length: 50 }, (_, i) => ({
    id: `Q${String(i + 1).padStart(2, "0")}`, slug: `s${String(i).padStart(2, "0")}-${"a".repeat(36)}`, version: 3, currentVersion: 4,
  }));
  assert.equal(changed[0].slug.length, 40);
  const line = scoreboardView(fixture({ removed: { missing: [], changed } })).removed.find((l) => l.startsWith("  바뀜: "));
  const length = [...line].length;
  // 서버는 한 줄에 20,000자까지 받는다 — src/lib/eval-input.ts의 LINE_MAX.
  assert.ok(length > 500, String(length));
  assert.ok(length < 20_000, String(length));
});
