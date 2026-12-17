import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCtx, readJsonl, runEval, parseUntil, rebuildReport, SetupError, READ_TOOLS,
} from "../lib/run.mjs";
import { checkSetup, probeToolCalling, probeFailureText } from "../lib/check.mjs";
import { InfraError } from "../lib/llm.mjs";
import { fakeLlm, fakeLlmFn, fakeMcp, toolCall, assistant, assistantText } from "./fakes.mjs";

// 이 파일이 만드는 임시 폴더는 모두 TMP 아래에 두고 끝나면 지운다.
const TMP = mkdtempSync(join(tmpdir(), "wiki-eval-run-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const SEVEN = ["list_spaces", "list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"];
const json = (o) => ({ text: JSON.stringify(o), isError: false });
const notFound = () => ({ text: '요청 실패 (HTTP 404)\n{"error":"페이지가 없습니다."}', isError: true });

const DOCS = {
  d1: { title: "배포 절차", content: "배포는 금요일에 한다.", version: 1 },
  d2: { title: "롤백", content: "롤백은 운영자가 한다.", version: 2 },
};
const PAGES = [
  { slug: "overview", sources: [] },
  { slug: "deploy", sources: [{ slug: "d1", changed: false }, { slug: "d2", changed: true }] },
];

// 위키 하나를 흉내 내는 가짜 MCP. 도구 일곱 개를 모두 내놓는다.
function wikiMcp({ role = "viewer", tools = SEVEN } = {}) {
  return fakeMcp({
    instructions: "안내문",
    tools: tools.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
    handler: (name, args) => {
      if (name === "list_spaces") return json({ spaces: [{ key: "DOCS", name: "문서", description: "", visibility: "private", role }] });
      if (name === "list_wiki_pages") return json({ pages: PAGES.map((p) => ({ slug: p.slug, title: p.slug })), nextOffset: null, overview: "overview", rules: "" });
      if (name === "get_wiki_page") {
        const p = PAGES.find((x) => x.slug === args.slug);
        return json({ slug: p.slug, title: p.slug, content: "", version: 1, sources: p.sources });
      }
      if (name === "get_page") return DOCS[args.slug] ? json({ slug: args.slug, ...DOCS[args.slug] }) : notFound();
      return json({ results: [] });
    },
  });
}

const Q1 = { id: "q1", question: "배포는 언제 하나요?", expect: "answer", points: ["금요일"], sources: [{ slug: "d1", version: 1 }] };
const Q2 = { id: "q2", question: "사내 식당 메뉴는?", expect: "absent" };
const q = (id, over = {}) => ({ ...Q1, id, question: `${id} 질문`, ...over });

function questionFile(questions, space = "DOCS") {
  const dir = mkdtempSync(join(TMP, "q-"));
  const file = join(dir, "questions.json");
  writeFileSync(file, JSON.stringify({ space, questions }));
  return { dir, file };
}
const tempRoot = () => mkdtempSync(join(TMP, "run-"));

// 질문 글마다 할 일: answer(바로 답) | decline | text(글만 두 번 → failed) | browse(도구 하나 부르고 답)
function solver(plan = {}, fallback = "answer") {
  return fakeLlmFn(({ messages, tools }) => {
    const text = messages[1].content;
    const how = plan[text] ?? fallback;
    if (how === "text") return assistantText("모르겠습니다");
    if (how === "browse" && !messages.some((m) => m.role === "tool")) return assistant(toolCall(tools[0].function.name, {}));
    return assistant(toolCall("submit_answer", { answered: how !== "decline", answer: `${text}의 답`, citations: [] }));
  });
}

// 채점자. fail(사용자 글)이 무언가를 돌려주면 그것을 쓴다.
function judge({ contradicts = false, fail } = {}) {
  return fakeLlmFn(({ messages }) => {
    const special = fail?.(messages[1].content);
    if (special) return special;
    return assistant(toolCall("submit_verdict", { points: [true], contradicts, note: "이유" }));
  }, { model: "judge-model" });
}

const latest = (rows) => new Map(rows.map((r) => [`${r.qid}/${r.arm}`, r]));
const collect = () => { const lines = []; return { lines, out: (l) => lines.push(l) }; };

async function run(over = {}) {
  const { dir, file } = over.qf ?? questionFile([Q1, Q2]);
  const runRoot = over.runRoot ?? tempRoot();
  const mcp = over.mcp ?? wikiMcp();
  const llm = over.llm ?? solver({ [Q2.question]: "decline" });
  const judgeLlm = over.judgeLlm ?? judge();
  const { lines, out } = collect();
  const result = await runEval({ questionFile: file, runRoot, mcp, llm, judgeLlm, out, concurrency: 1, ...over.args });
  const files = (name) => readJsonl(join(result.runDir, name));
  return { ...result, dir, file, runRoot, mcp, llm, judgeLlm, lines, answers: files("answers.jsonl"), verdicts: files("verdicts.jsonl") };
}

test("준비: 위키 목록을 끝까지 읽고 근거를 모은다", async () => {
  const nfd = "결재".normalize("NFD");
  const offsets = [];
  const mcp = fakeMcp({
    handler: (name, args) => {
      if (name === "list_spaces") return json({ spaces: [{ key: "DOCS", role: "viewer" }] });
      if (name === "list_wiki_pages") {
        offsets.push(args.offset);
        assert.equal(args.limit, 100);
        return args.offset === 0
          ? json({ pages: [{ slug: "a" }, { slug: "b" }], nextOffset: 2, overview: "a", rules: "b" })
          : json({ pages: [{ slug: "c" }], nextOffset: null, overview: "a", rules: "b" });
      }
      if (name === "get_wiki_page") {
        const sources = { a: [], b: [{ slug: "d1", changed: false }], c: [{ slug: nfd, changed: true }, { slug: "d3" }] }[args.slug];
        return json({ slug: args.slug, title: args.slug, content: "", version: 1, sources });
      }
      throw new Error(`예상하지 않은 호출: ${name}`);
    },
  });
  const ctx = await buildCtx({ mcp, space: "DOCS", questions: [] });
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(ctx.space, "DOCS");
  assert.equal(ctx.wikiSources.size, 3);
  assert.deepEqual(ctx.wikiSources.get("c"), [{ slug: "결재".normalize("NFC"), changed: true }, { slug: "d3", changed: false }]);
  assert.deepEqual([...ctx.wikiPageSlugs], ["wiki-a", "wiki-b", "wiki-c"]);
  assert.deepEqual([...ctx.roleSlugs], ["a", "b"]);
  assert.deepEqual([...ctx.changedSources], ["결재".normalize("NFC")]);
  assert.equal(ctx.sourceDocs.size, 0);
  assert.ok(mcp.calls.every((c) => c.name === "list_spaces" || c.args.space === "DOCS"));
});

test("준비: 질문의 근거 원문을 읽는다", async () => {
  const mcp = wikiMcp();
  const questions = [
    q("a", { sources: [{ slug: "d1", version: 1 }, { slug: "gone", version: 1 }] }),
    q("b", { sources: [{ slug: "d1", version: 1 }] }),
    Q2,
  ];
  const ctx = await buildCtx({ mcp, space: "DOCS", questions });
  assert.deepEqual(ctx.sourceDocs.get("d1"), DOCS.d1);
  assert.equal(ctx.sourceDocs.get("gone"), null);
  const pageReads = mcp.calls.filter((c) => c.name === "get_page").map((c) => c.args.slug);
  assert.deepEqual(pageReads, ["d1", "gone"]);

  const broken = fakeMcp({ handler: (name) => (name === "list_spaces" ? { text: "요청 실패 (HTTP 401)\n{}", isError: true } : json({})) });
  await assert.rejects(buildCtx({ mcp: broken, space: "DOCS", questions: [] }), { message: "list_spaces: 요청 실패 (HTTP 401)" });
});

test("읽기 전용 토큰이 아니면 시작하지 않는다", async () => {
  await assert.rejects(
    buildCtx({ mcp: wikiMcp({ role: "editor" }), space: "DOCS", questions: [] }),
    (e) => e instanceof SetupError && e.message === "읽기 전용 토큰이 아닙니다(역할: editor). 측정은 읽기 전용 토큰으로만 돕니다.",
  );
  await assert.rejects(
    buildCtx({ mcp: wikiMcp(), space: "OTHER", questions: [] }),
    (e) => e instanceof SetupError && e.message === "이 토큰으로는 OTHER 스페이스를 읽을 수 없습니다.",
  );
  const runRoot = tempRoot();
  await assert.rejects(run({ runRoot, mcp: wikiMcp({ role: "editor" }) }), SetupError);
  assert.deepEqual(readdirSync(runRoot), []);
});

test("질문 2개 × 방식 3개를 풀고 점수표를 쓴다", async () => {
  const r = await run({ llm: solver({ [Q2.question]: "decline" }, "browse") });
  assert.equal(r.answers.length, 6);
  assert.equal(r.verdicts.length, 6);
  for (const name of ["report.md", "summary.json", "meta.json"]) assert.ok(existsSync(join(r.runDir, name)), name);
  assert.deepEqual(readdirSync(r.runRoot), [r.runDir.split("/").at(-1)]);
  assert.deepEqual(readdirSync(r.dir), ["questions.json"]);

  const order = r.answers.map((a) => `${a.qid}/${a.arm}`);
  assert.deepEqual(order, ["q1/source", "q1/wiki", "q1/wiki-first", "q2/source", "q2/wiki", "q2/wiki-first"]);
  assert.deepEqual(r.verdicts.map((v) => v.verdict), ["correct", "correct", "correct", "absent_correct", "absent_correct", "absent_correct"]);
  assert.ok(r.verdicts.every((v) => v.judgeModel === "judge-model" && typeof v.at === "string"));
  assert.deepEqual(r.verdicts[0].points, [true]);

  const meta = JSON.parse(readFileSync(join(r.runDir, "meta.json"), "utf8"));
  assert.deepEqual(Object.keys(meta), [
    "runId", "space", "model", "judgeModel", "arms", "limit", "maxToolCalls", "questionFile", "questionFileSha256", "startedAt", "removed", "questions", "ctx",
  ]);
  assert.equal(meta.runId, r.runDir.split("/").at(-1));
  assert.match(meta.runId, /^\d{8}-\d{6}$/);
  assert.deepEqual(meta.arms, ["source", "wiki", "wiki-first"]);
  assert.equal(meta.limit, null);
  assert.equal(meta.maxToolCalls, 20);
  assert.match(meta.questionFileSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(meta.questions.map((x) => x.id), ["q1", "q2"]);
  assert.deepEqual(meta.ctx.sourceDocs, [{ slug: "d1", title: "배포 절차", version: 1 }]);
  assert.deepEqual(meta.ctx.wikiPageSlugs, ["wiki-overview", "wiki-deploy"]);
  assert.deepEqual(meta.ctx.changedSources, ["d2"]);

  assert.equal(r.summary.pending, 0);
  assert.equal(r.summary.runId, meta.runId);
  assert.deepEqual(JSON.parse(readFileSync(join(r.runDir, "summary.json"), "utf8")), r.summary);
  assert.ok(r.lines.includes("[1/6] q1 · 원문만 · 정답"));
  assert.ok(r.lines.some((l) => l.startsWith("스페이스 DOCS · 모델 fake-model · 채점 judge-model")));
});

test("읽기 도구만 부른다", async () => {
  const r = await run({ llm: solver({}, "browse") });
  assert.ok(r.mcp.calls.length > 6);
  for (const c of r.mcp.calls) assert.ok(SEVEN.includes(c.name), c.name);
  assert.deepEqual([...READ_TOOLS].sort(), [...SEVEN].sort());
});

test("뺀 질문은 풀지 않는다", async () => {
  const changed = q("q3", { sources: [{ slug: "d1", version: 2 }] });
  const missing = q("q4", { sources: [{ slug: "gone", version: 1 }] });
  const r = await run({ qf: questionFile([Q1, changed, missing, Q2]), args: { arms: ["wiki"] } });
  assert.deepEqual(r.answers.map((a) => a.qid), ["q1", "q2"]);
  const meta = JSON.parse(readFileSync(join(r.runDir, "meta.json"), "utf8"));
  assert.deepEqual(meta.removed.changed, [{ id: "q3", slug: "d1", version: 2, currentVersion: 1 }]);
  assert.deepEqual(meta.removed.missing, [{ id: "q4", slug: "gone" }]);
  assert.deepEqual(r.summary.removed, meta.removed);
  assert.deepEqual(meta.questions.map((x) => x.id), ["q1", "q2"]);
});

test("채점은 답한 answer 질문만 한다", async () => {
  const qs = [Q1, q("q3"), q("q4"), Q2, { ...Q2, id: "q5", question: "q5 질문" }];
  const llm = solver({ "q3 질문": "decline", "q4 질문": "text", [Q2.question]: "decline" });
  const r = await run({ qf: questionFile(qs), llm, args: { arms: ["wiki"] } });
  assert.equal(r.judgeLlm.requests.length, 1);
  assert.match(r.judgeLlm.requests[0].messages[1].content, /배포는 언제 하나요\?/);
  assert.match(r.judgeLlm.requests[0].messages[1].content, /배포는 금요일에 한다\./);
  const v = latest(r.verdicts);
  assert.equal(v.get("q1/wiki").verdict, "correct");
  assert.equal(v.get("q3/wiki").verdict, "declined");
  assert.equal(v.get("q4/wiki").verdict, "failed");
  assert.equal(v.get("q2/wiki").verdict, "absent_correct");
  assert.equal(v.get("q5/wiki").verdict, "fabricated");
});

test("채점이 실패하면 unjudged로 남는다", async () => {
  const fail = (text) => {
    if (text.includes("q3 질문")) return assistantText("정답 같습니다");
    if (text.includes("q4 질문")) throw new InfraError("llm_5xx", "LLM 서버 오류 (HTTP 500)");
    return null;
  };
  const r = await run({ qf: questionFile([q("q3"), q("q4")]), judgeLlm: judge({ fail }), args: { arms: ["wiki"] } });
  assert.deepEqual(r.verdicts.map((v) => v.verdict), ["unjudged", "unjudged"]);
  assert.ok(r.verdicts.every((v) => v.points === undefined));
  assert.equal(r.summary.arms.wiki.unjudged, 2);
});

test("--limit은 앞에서부터 N개만 푼다", async () => {
  const r = await run({ qf: questionFile([q("q3"), q("q4"), q("q5")]), args: { arms: ["source"], limit: 2 } });
  assert.deepEqual(r.answers.map((a) => a.qid), ["q3", "q4"]);
  const meta = JSON.parse(readFileSync(join(r.runDir, "meta.json"), "utf8"));
  assert.equal(meta.limit, 2);
  assert.deepEqual(meta.arms, ["source"]);
  assert.equal(r.summary.counts.total, 2);
});

test("끝 시각을 다음에 오는 그 시각으로 읽는다", () => {
  const at = (s) => new Date(s); // 현지 시각
  assert.deepEqual(parseUntil("07:00", at("2026-12-16T19:00:00")), at("2026-12-17T07:00:00"));
  assert.deepEqual(parseUntil("07:00", at("2026-12-16T06:50:00")), at("2026-12-16T07:00:00"));
  assert.deepEqual(parseUntil("7:05", at("2026-12-16T07:05:00")), at("2026-12-17T07:05:00"));
  assert.throws(() => parseUntil("25:00", at("2026-12-16T19:00:00")), /HH:MM/);
  assert.throws(() => parseUntil("07:60", at("2026-12-16T19:00:00")), /HH:MM/);
  assert.throws(() => parseUntil("7시", at("2026-12-16T19:00:00")), /HH:MM/);
});

test("끝 시각이 지나면 새 질문을 시작하지 않는다", async () => {
  const llm = solver({ [Q2.question]: "decline" });
  const early = new Date(2026, 11, 16, 6, 0);
  const late = new Date(2026, 11, 16, 7, 30);
  const now = () => (llm.requests.length >= 2 ? late : early);
  const r = await run({ llm, args: { until: new Date(2026, 11, 16, 7, 0), now } });
  assert.match(r.runDir, /20261216-060000$/);
  assert.equal(r.answers.length, 2);
  assert.equal(r.verdicts.length, 2);
  assert.equal(r.summary.pending, 4);
  assert.equal(r.stopped, true);
  const report = readFileSync(join(r.runDir, "report.md"), "utf8");
  assert.equal(report.split("\n")[0], "주의: (질문, 방식) 4개를 아직 풀지 않았습니다.");
  assert.equal(r.lines.at(-1), `이어서 돌리려면: node scripts/wiki-eval/eval.mjs run ${r.file} --resume ${r.runDir}`);

  const again = await run({ qf: { dir: r.dir, file: r.file }, runRoot: r.runRoot, args: { resumeDir: r.runDir } });
  assert.equal(again.runDir, r.runDir);
  assert.equal(again.llm.requests.length, 4);
  assert.equal(again.answers.length, 6);
  assert.equal(again.summary.pending, 0);
  assert.equal(again.stopped, false);
  assert.ok(!again.lines.at(-1).includes("--resume"));
  assert.deepEqual(readdirSync(r.runRoot), ["20261216-060000"]);
});

test("시작과 진행을 알린다", async () => {
  const seen = [];
  const r = await run({ args: {
    arms: ["source", "wiki"],
    onStart: (s) => { seen.push(["start", s.total, s.done, Boolean(s.runDir), s.meta.arms]); },
    onProgress: (p) => { seen.push(["progress", p.done, p.total]); },
  } });
  assert.deepEqual(seen[0], ["start", 4, 0, true, ["source", "wiki"]]);
  assert.deepEqual(seen.slice(1), [["progress", 1, 4], ["progress", 2, 4], ["progress", 3, 4], ["progress", 4, 4]]);
  assert.equal(r.stopped, false);
});

test("알림이 던져도 실행은 끝난다", async () => {
  const boom = () => { throw new Error("닿지 않음"); };
  const r = await run({ args: { onStart: boom, onProgress: boom } });
  assert.equal(r.summary.pending, 0);
  assert.equal(r.answers.length, 6);
  assert.ok(r.lines.some((l) => l.includes("닿지 않음")));
});

test("이어 돌리기", async () => {
  // 끝 시각이 이미 지나 아무것도 풀지 않은 실행 폴더를 만든다.
  const first = await run({ args: { until: new Date(2026, 11, 16, 7, 0), now: () => new Date(2026, 11, 16, 8, 0) } });
  assert.equal(first.answers.length, 0);
  assert.equal(first.summary.pending, 6);

  const rec = (qid, arm, fields) => JSON.stringify({ qid, arm, ...fields, calls: [], usage: null, model: "fake-model", at: "2026-12-16T00:00:00.000Z", ms: 1 });
  writeFileSync(join(first.runDir, "answers.jsonl"), [
    rec("q1", "source", { status: "answered", answer: "금요일", citations: [] }),
    rec("q1", "wiki", { status: "failed", failure: "format" }),
    rec("q2", "source", { status: "declined", answer: "없음", citations: [] }),
    rec("q1", "wiki-first", { status: "infra", infra: "llm_5xx" }),
  ].join("\n") + '\n{"qid":"q2","arm":"wiki","sta');
  writeFileSync(join(first.runDir, "verdicts.jsonl"), [
    JSON.stringify({ qid: "q1", arm: "source", verdict: "unjudged", judgeModel: "judge-model", at: "x" }),
    JSON.stringify({ qid: "q1", arm: "wiki", verdict: "failed", judgeModel: "judge-model", at: "x" }),
    JSON.stringify({ qid: "q1", arm: "wiki-first", verdict: "infra", judgeModel: "judge-model", at: "x" }),
  ].join("\n") + "\n");

  const r = await run({ qf: { dir: first.dir, file: first.file }, runRoot: first.runRoot, args: { resumeDir: first.runDir, concurrency: 3 } });
  const solved = r.llm.requests.map((x) => x.messages[1].content).sort();
  assert.deepEqual(solved, [Q1.question, Q2.question, Q2.question].sort());
  assert.equal(r.judgeLlm.requests.length, 2);
  assert.equal(r.answers.length, 7);
  const a = latest(r.answers);
  assert.equal(a.size, 6);
  assert.equal(a.get("q1/source").answer, "금요일");
  assert.equal(a.get("q1/wiki").status, "failed");
  assert.equal(a.get("q1/wiki-first").status, "answered");
  const v = latest(r.verdicts);
  assert.deepEqual(
    ["q1/source", "q1/wiki", "q1/wiki-first", "q2/source", "q2/wiki", "q2/wiki-first"].map((k) => v.get(k)?.verdict),
    ["correct", "failed", "correct", "absent_correct", "absent_correct", "absent_correct"],
  );
  assert.equal(r.summary.pending, 0);
  assert.equal(r.summary.arms.source.unjudged, 0);
  const meta = JSON.parse(readFileSync(join(r.runDir, "meta.json"), "utf8"));
  assert.equal(meta.runId, first.summary.runId);
});

test("이어 돌리기: 질문 파일이 바뀌면 시작하지 않는다", async () => {
  const first = await run({ args: { until: new Date(2026, 11, 16, 7, 0), now: () => new Date(2026, 11, 16, 8, 0) } });
  appendFileSync(first.file, "\n");
  await assert.rejects(
    run({ qf: { dir: first.dir, file: first.file }, runRoot: first.runRoot, args: { resumeDir: first.runDir } }),
    (e) => e instanceof SetupError && e.message === "질문 파일이 실행을 시작할 때와 달라졌습니다. 새 실행으로 시작하세요.",
  );
});

test("점수표를 저장된 결과로 다시 만든다", async () => {
  const r = await run({ judgeLlm: judge({ contradicts: true }) });
  rmSync(join(r.runDir, "report.md"));
  rmSync(join(r.runDir, "summary.json"));
  const summary = rebuildReport(r.runDir);
  assert.deepEqual(summary, r.summary);
  assert.deepEqual(JSON.parse(readFileSync(join(r.runDir, "summary.json"), "utf8")), r.summary);
  const report = readFileSync(join(r.runDir, "report.md"), "utf8");
  assert.ok(report.startsWith("# 위키 답변 측정"));
  assert.ok(report.includes(`| q1 | 원문만 | 오답 | 못 찾음 | ${Q1.question}의 답 |`), report);
  assert.throws(() => rebuildReport(r.dir), SetupError);
});

test("readJsonl은 없는 파일을 빈 목록으로, 깨진 줄은 버린다", () => {
  const dir = tempRoot();
  assert.deepEqual(readJsonl(join(dir, "none.jsonl")), []);
  writeFileSync(join(dir, "a.jsonl"), '{"a":1}\n\nnot json\n{"b":2}\n{"c":');
  assert.deepEqual(readJsonl(join(dir, "a.jsonl")), [{ a: 1 }, { b: 2 }]);
});

const pingLlm = () => fakeLlm([assistant(toolCall("ping", {}))]);

test("check: 도구 호출이 안 되는 엔드포인트를 알린다", async () => {
  const { lines, out } = collect();
  const llm = fakeLlm([assistantText("pong")]);
  const ok = await checkSetup({ questionFile: questionFile([Q1, Q2]).file, mcp: wikiMcp(), llm, out });
  assert.equal(ok, false);
  assert.ok(lines.includes("실패: LLM 엔드포인트가 도구 호출을 돌려주지 않았습니다."));
  assert.deepEqual(llm.requests[0].messages, [{ role: "user", content: "ping 도구를 호출하세요." }]);
  assert.deepEqual(llm.requests[0].tools.map((t) => t.function.name), ["ping"]);

  const { lines: l2, out: o2 } = collect();
  const down = fakeLlm([new InfraError("llm_conn", "LLM 서버에 연결하지 못했습니다: refused")]);
  assert.equal(await checkSetup({ questionFile: questionFile([Q1]).file, mcp: wikiMcp(), llm: down, out: o2 }), false);
  assert.ok(l2.includes("실패: LLM 엔드포인트 오류 (llm_conn): LLM 서버에 연결하지 못했습니다: refused"));
});

test("check: 다 되면 한 줄씩 알린다", async () => {
  const { lines, out } = collect();
  const ok = await checkSetup({ questionFile: questionFile([Q1, Q2]).file, mcp: wikiMcp(), llm: pingLlm(), out });
  assert.equal(ok, true);
  for (const line of ["통과: 질문 파일 (질문 2개)", "통과: MCP 연결, 읽기 전용 토큰 (DOCS)", "통과: 읽기 도구 7개", "통과: LLM 도구 호출 (fake-model)"]) {
    assert.ok(lines.includes(line), line);
  }
  assert.ok(!lines.some((l) => l.startsWith("실패:")));

  const { lines: l2, out: o2 } = collect();
  const editor = await checkSetup({
    questionFile: questionFile([Q1]).file, mcp: wikiMcp({ role: "editor", tools: SEVEN.slice(1) }), llm: pingLlm(), out: o2,
  });
  assert.equal(editor, false);
  assert.ok(l2.includes("실패: 읽기 전용 토큰이 아닙니다(역할: editor). 측정은 읽기 전용 토큰으로만 돕니다."));
  assert.ok(l2.includes("실패: 읽기 도구가 없습니다: list_spaces"));
  assert.ok(l2.includes("통과: LLM 도구 호출 (fake-model)"));

  const { lines: l3, out: o3 } = collect();
  const { file } = questionFile([{ id: "x" }]);
  assert.equal(await checkSetup({ questionFile: file, mcp: wikiMcp(), llm: pingLlm(), out: o3 }), false);
  assert.ok(l3.some((l) => l.startsWith("실패: 질문 파일")));
  assert.ok(l3.includes("통과: LLM 도구 호출 (fake-model)"));
});

test("check: 뺀 질문과 뒤처진 위키 질문을 미리 알려 준다", async () => {
  const stale = (id) => q(id, { sources: [{ slug: "d2", version: 2 }] });
  const qs = [Q1, stale("q2"), q("q3", { sources: [{ slug: "d1", version: 2 }] }), { ...Q2, id: "q4" }, stale("q5")];
  const { lines, out } = collect();
  const ok = await checkSetup({ questionFile: questionFile(qs).file, mcp: wikiMcp(), llm: pingLlm(), out });
  assert.equal(ok, true);
  const at = lines.indexOf("뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 1");
  assert.ok(at >= 0, lines.join("\n"));
  assert.match(lines[at + 1], /^ {2}.*q3/);
  assert.ok(lines.includes("뒤처진 위키 질문 2개: q2, q5"));

  const { lines: l2, out: o2 } = collect();
  await checkSetup({ questionFile: questionFile([Q1]).file, mcp: wikiMcp(), llm: pingLlm(), out: o2 });
  assert.ok(l2.includes("뺀 질문: 근거 원문이 없어짐 0 · 근거 원문이 바뀜 0"));
  assert.ok(l2.includes("뒤처진 위키 질문 0개"));
});

// ---- 누적 파일 ----

const ledgerFile = (runRoot, space = "DOCS") => join(runRoot, "ledger", `${encodeURIComponent(space)}.jsonl`);
const failingSolver = () => solver({ [Q1.question]: "text", [Q2.question]: "decline" });

test("다른 답 모델로 맞힌 것은 회복으로 적지 않는다", async () => {
  const qf = questionFile([Q1]);
  const runRoot = tempRoot();
  const go = (model, judgeLlm) => run({ qf, runRoot, llm: Object.assign(solver(), { model }), judgeLlm, args: { arms: ["source"] } });
  await go("a", judge({ contradicts: true }));
  await go("b", judge());
  await go("a", judge());
  const rows = readJsonl(ledgerFile(runRoot));
  assert.deepEqual(rows.map((r) => [r.model, r.verdict, r.recovered === true]), [["a", "wrong", false], ["a", "correct", true]]);
});

test("실행 뒤 누적 파일에 덧붙는다", async () => {
  const first = await run({ llm: failingSolver() });
  const file = ledgerFile(first.runRoot);
  const rows1 = readJsonl(file);
  // Q1은 세 방식 모두 failed, Q2는 모두 absent_correct
  assert.deepEqual(rows1.map((r) => `${r.qid}/${r.arm}/${r.verdict}`), ["q1/source/failed", "q1/wiki/failed", "q1/wiki-first/failed"]);
  assert.ok(rows1.every((r) => r.runId === first.summary.runId && r.model === "fake-model"));
  assert.equal(rows1[2].path, "wiki");
  assert.equal(rows1[0].path, null);
  assert.ok(first.lines.includes(`누적 파일에 3줄 덧붙임: ${file}`));
  assert.equal(first.lines.filter((l) => l.startsWith("누적 파일에")).length, 1);

  // 같은 실행 폴더가 아닌 두 번째 실행(이번엔 맞음)은 뒤에 덧붙고 recovered가 붙는다
  const second = await run({ runRoot: first.runRoot });
  const rows2 = readJsonl(file);
  assert.equal(rows2.length, 6);
  assert.deepEqual(rows2.slice(0, 3), rows1);
  assert.deepEqual(rows2.slice(3).map((r) => [r.verdict, r.recovered]), [["correct", true], ["correct", true], ["correct", true]]);
  assert.notEqual(rows2[3].runId, rows1[0].runId);
  assert.equal(readdirSync(first.runRoot).filter((n) => n !== "ledger").length, 2);
  assert.ok(second.lines.some((l) => l.startsWith("누적 파일에 3줄")));

  // 덧붙일 줄이 없으면 아무것도 쓰지 않는다
  const third = await run({ runRoot: first.runRoot });
  assert.equal(readJsonl(file).length, 6);
  assert.ok(!third.lines.some((l) => l.startsWith("누적 파일에")));
});

test("이어 돌린 실행은 이미 적은 줄을 다시 쓰지 않는다", async () => {
  const llm = failingSolver();
  const early = new Date(2026, 11, 16, 6, 0);
  const late = new Date(2026, 11, 16, 7, 30);
  const now = () => (llm.requests.length >= 2 ? late : early);
  const first = await run({ llm, args: { until: new Date(2026, 11, 16, 7, 0), now } });
  const file = ledgerFile(first.runRoot);
  const written = readJsonl(file);
  assert.ok(written.length > 0 && written.length < 3);
  // 끝 시각에 멈춘 실행은 누적 파일 줄, 결과 파일 줄 다음에 이어서 돌리는 안내가 마지막이다
  assert.ok(first.lines.at(-1).includes("--resume"));
  assert.ok(first.lines.at(-2).startsWith("결과 파일:"));
  assert.ok(first.lines.at(-3).startsWith("누적 파일에"));

  const again = await run({ qf: { dir: first.dir, file: first.file }, runRoot: first.runRoot, args: { resumeDir: first.runDir }, llm: failingSolver() });
  const rows = readJsonl(file);
  const keys = rows.map((r) => `${r.runId}|${r.qid}|${r.arm}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(rows.map((r) => `${r.qid}/${r.arm}`), ["q1/source", "q1/wiki", "q1/wiki-first"]);
  assert.deepEqual(rows.slice(0, written.length), written);
  assert.ok(again.lines.some((l) => l.startsWith("누적 파일에")));
});

// ---- 이어 돌리기: 처음 실행의 설정을 지킨다 ----

// 끝 시각이 이미 지나 아무것도 풀지 않은 실행 폴더를 만든다.
const PAST = { until: new Date(2026, 11, 16, 7, 0), now: () => new Date(2026, 11, 16, 8, 0) };
const emptyRun = (args = {}, over = {}) => run({ qf: questionFile([Q1]), ...over, args: { arms: ["source"], ...PAST, ...args } });
const resumeOf = (first, args = {}, over = {}) =>
  run({ qf: { dir: first.dir, file: first.file }, runRoot: first.runRoot, ...over, args: { resumeDir: first.runDir, ...args } });
// 도구만 계속 부르고 답하지 않는 모델. 기록의 호출 수가 곧 한도다.
const looping = (model) => fakeLlmFn(({ tools }) => assistant(toolCall(tools[0].function.name, {})), model ? { model } : undefined);
const metaOf = (r) => JSON.parse(readFileSync(join(r.runDir, "meta.json"), "utf8"));

test("도구 호출 한도를 meta.json에 적고 이어 돌릴 때 그 값을 쓴다", async () => {
  const first = await emptyRun({ maxToolCalls: 3 });
  assert.equal(metaOf(first).maxToolCalls, 3);
  const again = await resumeOf(first, { maxToolCalls: 5 }, { llm: looping() });
  assert.ok(again.lines.includes("이어 돌리기: 도구 호출 한도는 처음 실행대로 3회를 씁니다."), again.lines.join("\n"));
  assert.deepEqual(again.answers.map((a) => [a.status, a.failure, a.calls.length]), [["failed", "limit", 3]]);
  assert.equal(metaOf(again).maxToolCalls, 3);

  // 같은 값이거나 주지 않으면 알리지 않는다
  for (const args of [{ maxToolCalls: 3 }, {}]) {
    const r = await resumeOf(await emptyRun({ maxToolCalls: 3 }), args, { llm: looping() });
    assert.ok(!r.lines.some((l) => l.includes("도구 호출 한도")), JSON.stringify(args));
    assert.equal(r.answers[0].calls.length, 3);
  }
  // 새 실행에서 주지 않으면 20
  assert.equal(metaOf(await emptyRun()).maxToolCalls, 20);
});

test("한도가 적히지 않은 예전 meta.json이면 이번에 준 값을 쓴다", async () => {
  const first = await emptyRun({ maxToolCalls: 3 });
  const meta = metaOf(first);
  delete meta.maxToolCalls;
  writeFileSync(join(first.runDir, "meta.json"), JSON.stringify(meta));
  const again = await resumeOf(first, { maxToolCalls: 2 }, { llm: looping() });
  assert.ok(!again.lines.some((l) => l.includes("도구 호출 한도")));
  assert.equal(again.answers[0].calls.length, 2);
  assert.equal(metaOf(again).maxToolCalls, 2);
});

test("이어 돌리기: 답 모델이나 채점 모델이 다르면 시작하지 않는다", async () => {
  const first = await emptyRun();
  await assert.rejects(
    resumeOf(first, {}, { llm: looping("model-B") }),
    (e) => e instanceof SetupError && e.message.includes("fake-model") && e.message.includes("model-B") && e.message.includes("새 실행"),
  );
  await assert.rejects(
    resumeOf(first, {}, { judgeLlm: fakeLlmFn(() => assistantText("x"), { model: "judge-B" }) }),
    (e) => e instanceof SetupError && e.message.includes("judge-model") && e.message.includes("judge-B") && e.message.includes("새 실행"),
  );
  assert.ok(!existsSync(join(first.runDir, "answers.jsonl")));
});

test("이어 돌리기: 끝 시각이 지났으면 다시 채점도 하지 않는다", async () => {
  const first = await emptyRun();
  const line = (o) => `${JSON.stringify(o)}\n`;
  writeFileSync(join(first.runDir, "answers.jsonl"),
    line({ qid: "q1", arm: "source", status: "answered", answer: "금요일", citations: [], calls: [], usage: null, model: "fake-model", at: "x", ms: 1 }));
  writeFileSync(join(first.runDir, "verdicts.jsonl"), line({ qid: "q1", arm: "source", verdict: "unjudged", judgeModel: "judge-model", at: "x" }));
  const again = await resumeOf(first, { ...PAST });
  assert.equal(again.judgeLlm.requests.length, 0);
  assert.equal(again.verdicts.length, 1);
  assert.equal(again.lines.at(-1), `이어서 돌리려면: node scripts/wiki-eval/eval.mjs run ${first.file} --resume ${first.runDir}`);
});

test("끝 시각을 주면 실행 폴더 다음 줄에 실제 끝 시각을 찍는다", async () => {
  const r = await emptyRun();
  const i = r.lines.indexOf(`실행 폴더: ${r.runDir}`);
  assert.equal(r.lines[i + 1], "끝 시각: 2026-12-16 07:00");
  const plain = await run({ args: { arms: ["source"] } });
  assert.ok(!plain.lines.some((l) => l.startsWith("끝 시각:")));
});

test("끝에 결과 파일을 알리고, 남은 일이 있으면 이어 돌리는 명령을 맨 끝에 찍는다", async () => {
  // 다 끝났으면 결과 파일이 마지막 줄이다
  const done = await run({ args: { arms: ["source"] } });
  assert.equal(done.lines.at(-1), `결과 파일: ${join(done.runDir, "report.md")}`);
  assert.ok(!done.lines.some((l) => l.startsWith("이어서 돌리려면")));

  // 채점 실패가 남으면 이어 돌리는 명령이 마지막 줄이다
  const unjudged = await run({ judgeLlm: judge({ fail: () => assistantText("모름") }), args: { arms: ["source"] } });
  assert.equal(unjudged.lines.at(-2), `결과 파일: ${join(unjudged.runDir, "report.md")}`);
  assert.equal(unjudged.lines.at(-1), `이어서 돌리려면: node scripts/wiki-eval/eval.mjs run ${unjudged.file} --resume ${unjudged.runDir}`);

  // 기반 오류가 남아도 그렇다
  const broken = fakeLlmFn(() => { throw new InfraError("llm_5xx", "서버"); });
  const infra = await run({ llm: broken, args: { arms: ["source"] } });
  assert.equal(infra.summary.arms.source.infra, 2);
  assert.ok(infra.lines.at(-1).startsWith("이어서 돌리려면:"));

  // 점수표 → 누적 파일 → 결과 파일 → 이어 돌리기 순서
  const failing = await run({
    qf: questionFile([Q1, q("q3")]), llm: solver({ "q3 질문": "text" }), judgeLlm: judge({ fail: () => assistantText("모름") }), args: { arms: ["source"] },
  });
  assert.ok(failing.lines.at(-3).startsWith("누적 파일에"));
  assert.ok(failing.lines.at(-2).startsWith("결과 파일:"));
  assert.ok(failing.lines.at(-1).startsWith("이어서 돌리려면:"));
});

test("고른 방식의 도구가 서버에 없으면 시작하지 않는다", async () => {
  const runRoot = tempRoot();
  const mcp = wikiMcp({ tools: SEVEN.filter((n) => n !== "list_wiki_pages" && n !== "get_wiki_page") });
  await assert.rejects(
    run({ runRoot, mcp, args: { arms: ["source", "wiki"] } }),
    (e) => e instanceof SetupError && e.message.includes("list_wiki_pages") && e.message.includes("get_wiki_page") && !e.message.includes("search_pages"),
  );
  assert.deepEqual(readdirSync(runRoot), []);
  assert.equal(mcp.calls.length, 0);
  // 원문만이면 필요한 도구가 다 있으므로 돈다
  const ok = await run({ runRoot, mcp: wikiMcp({ tools: SEVEN.filter((n) => n !== "list_wiki_pages" && n !== "get_wiki_page") }), args: { arms: ["source"] } });
  assert.equal(ok.answers.length, 2);
});

test("check: 채점 모델이 다르면 채점 모델도 도구 호출을 확인한다", async () => {
  const qf = questionFile([Q1]).file;
  const { lines, out } = collect();
  const judgeOk = fakeLlm([assistant(toolCall("ping", {}))], { model: "judge-x" });
  assert.equal(await checkSetup({ questionFile: qf, mcp: wikiMcp(), llm: pingLlm(), judgeLlm: judgeOk, out }), true);
  assert.ok(lines.includes("통과: LLM 도구 호출 (fake-model)"));
  assert.ok(lines.includes("통과: 채점 모델 도구 호출 (judge-x)"));
  assert.ok(lines.indexOf("통과: 채점 모델 도구 호출 (judge-x)") > lines.indexOf("통과: LLM 도구 호출 (fake-model)"));
  assert.deepEqual(judgeOk.requests[0].tools.map((t) => t.function.name), ["ping"]);

  const { lines: l2, out: o2 } = collect();
  const noTools = fakeLlm([assistantText("pong")], { model: "judge-x" });
  assert.equal(await checkSetup({ questionFile: qf, mcp: wikiMcp(), llm: pingLlm(), judgeLlm: noTools, out: o2 }), false);
  assert.ok(l2.includes("실패: 채점 모델 도구 호출 (judge-x): 엔드포인트가 도구 호출을 돌려주지 않았습니다."), l2.join("\n"));

  const { lines: l3, out: o3 } = collect();
  const down = fakeLlm([new InfraError("llm_4xx", "LLM 요청이 거절되었습니다 (HTTP 404): no model")], { model: "judge-x" });
  assert.equal(await checkSetup({ questionFile: qf, mcp: wikiMcp(), llm: pingLlm(), judgeLlm: down, out: o3 }), false);
  assert.ok(l3.includes("실패: 채점 모델 도구 호출 (judge-x): 엔드포인트 오류 (llm_4xx): LLM 요청이 거절되었습니다 (HTTP 404): no model"), l3.join("\n"));

  // 같은 모델이면 한 번만 묻고 줄을 더하지 않는다
  const { lines: l4, out: o4 } = collect();
  const same = fakeLlm([], { model: "fake-model" });
  assert.equal(await checkSetup({ questionFile: qf, mcp: wikiMcp(), llm: pingLlm(), judgeLlm: same, out: o4 }), true);
  assert.equal(same.requests.length, 0);
  assert.ok(!l4.some((l) => l.includes("채점 모델")));
});

test("이어 돌릴 실행 폴더가 실행 루트 밖이면 시작하지 않는다", async () => {
  const first = await emptyRun();
  const otherRoot = tempRoot();
  await assert.rejects(
    run({ qf: { dir: first.dir, file: first.file }, runRoot: otherRoot, args: { resumeDir: first.runDir } }),
    (e) => e instanceof SetupError && e.message === `실행 폴더는 ${otherRoot} 아래에 있어야 합니다: ${first.runDir}`,
  );
  assert.deepEqual(readdirSync(otherRoot), []);
  assert.ok(!existsSync(join(first.runDir, "answers.jsonl")));
});

test("shouldStop이 참이면 새 쌍을 꺼내지 않고 풀던 쌍은 마무리한다", async () => {
  const llm = solver({ [Q2.question]: "decline" });
  const r = await run({ llm, args: { shouldStop: () => llm.requests.length >= 1 } });
  assert.equal(r.stopped, true);
  assert.ok(r.answers.length >= 1 && r.answers.length < 6);
  assert.equal(r.answers.length, r.verdicts.length);
  assert.ok(r.summary.pending > 0);
});

test("probeToolCalling: 도구 호출, 글만, 던짐", async () => {
  assert.equal(await probeToolCalling(pingLlm()), null);
  assert.deepEqual(await probeToolCalling(fakeLlm([assistantText("pong")])), { noTools: true });
  const err = new InfraError("llm_conn", "닿지 않음");
  assert.equal((await probeToolCalling(fakeLlm([err]))).error, err);
});

test("probeFailureText: 모델 이름이 끝에 붙는다", () => {
  assert.equal(probeFailureText("m-a", { noTools: true }), "도구 호출을 돌려주지 않았습니다 (m-a)");
  assert.equal(
    probeFailureText("m-a", { error: new InfraError("llm_conn", "닿지 않음") }),
    "엔드포인트 오류 (llm_conn): 닿지 않음 (m-a)",
  );
  assert.equal(probeFailureText("m-a", { error: new Error("뚝") }), "엔드포인트 오류: 뚝 (m-a)");
});
