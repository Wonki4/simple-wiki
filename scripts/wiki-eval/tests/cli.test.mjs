import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// eval.mjs를 실제로 띄워 본다. 설정도 네트워크도 필요 없는 길만 쓴다.
const EVAL = resolve(dirname(fileURLToPath(import.meta.url)), "../eval.mjs");
const RUN_ROOT = resolve(dirname(EVAL), ".run");
const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-cli-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const cli = (...args) => spawnSync(process.execPath, [EVAL, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });

// .run 밖에 실행 폴더처럼 생긴 폴더를 만든다.
function outsideRunDir() {
  const dir = mkdtempSync(join(TMP, "run-"));
  writeFileSync(join(dir, "meta.json"), JSON.stringify({
    runId: "x", space: "s", model: "m", judgeModel: "j", arms: ["wiki"], limit: null, maxToolCalls: 20,
    questions: [{ id: "q1", question: "?", expect: "absent" }], removed: { missing: [], changed: [] },
    ctx: { space: "s", wikiSources: [], wikiPageSlugs: [], roleSlugs: [], changedSources: [], sourceDocs: [] },
  }));
  writeFileSync(join(dir, "answers.jsonl"), "");
  writeFileSync(join(dir, "verdicts.jsonl"), "");
  return dir;
}

test("report와 audit은 실행 루트 밖의 폴더를 거절하고 아무것도 쓰지 않는다", () => {
  for (const command of ["report", "audit"]) {
    const dir = outsideRunDir();
    const before = readdirSync(dir).sort();
    const r = cli(command, dir);
    assert.equal(r.status, 2, `${command}: ${r.stderr}`);
    assert.equal(r.stderr.trim(), `실행 폴더는 ${RUN_ROOT} 아래에 있어야 합니다: ${dir}`);
    assert.equal(r.stdout, "");
    assert.deepEqual(readdirSync(dir).sort(), before, command);
  }
});

test("1 이상의 정수가 아닌 옵션 값은 '값은'으로 알린다", () => {
  const cases = [
    [["run", "q.json", "--limit", "0"], "--limit 값은 1 이상의 정수여야 합니다: 0"],
    [["run", "q.json", "--concurrency", "x"], "--concurrency 값은 1 이상의 정수여야 합니다: x"],
    [["run", "q.json", "--max-calls", "1.5"], "--max-calls 값은 1 이상의 정수여야 합니다: 1.5"],
    [["audit", "d", "--n", "abc"], "--n 값은 1 이상의 정수여야 합니다: abc"],
    [["audit", "d", "--seed", "0"], "--seed 값은 1 이상의 정수여야 합니다: 0"],
  ];
  for (const [args, message] of cases) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.equal(r.stderr.split("\n")[0], message, args.join(" "));
  }
});

test("audit-score의 구간도 바깥쪽으로 반올림한다", () => {
  const file = join(TMP, "audit.json");
  const entries = Array.from({ length: 3000 }, (_, i) => ({ n: i + 1, qid: `q${i}`, arm: "wiki", judge: "correct", human: i < 2970 ? "correct" : "wrong" }));
  writeFileSync(file, JSON.stringify(entries));
  const r = cli("audit-score", file);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split("\n")[0], "일치 2970/3000 (99.0%, 95% 구간 98~100%) · 안 채운 항목 0");
});

test("--publish는 위키 주소가 없으면 시작하지 않는다", () => {
  const r = cli("run", "q.json", "--publish");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^- EVAL_WIKI_URL: 값이 필요합니다$/m);
});

test("publish는 실행 루트 밖의 폴더를 거절한다", () => {
  const dir = outsideRunDir();
  const r = cli("publish", dir);
  assert.equal(r.status, 2);
  assert.equal(r.stderr.trim(), `실행 폴더는 ${RUN_ROOT} 아래에 있어야 합니다: ${dir}`);
});

test("serve는 인자를 받지 않는다", () => {
  const r = cli("serve", "extra");
  assert.equal(r.status, 2);
  assert.equal(r.stderr.split("\n")[0], "serve 명령은 인자를 받지 않습니다.");
  assert.match(r.stderr, /^ {2}node scripts\/wiki-eval\/eval\.mjs serve$/m);
});

test("serve는 설정이 없으면 시작하지 않는다", () => {
  const r = cli("serve");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^- EVAL_WIKI_URL: 값이 필요합니다$/m);
  assert.equal(r.stdout, "");
});
