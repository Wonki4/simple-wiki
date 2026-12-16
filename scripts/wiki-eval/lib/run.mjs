// 실행 조립: 위키에서 실행 맥락(Ctx)을 만들고, (질문, 방식)을 풀고 채점해 실행 폴더에 쌓고, 점수표를 쓴다.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { QuestionFileError, nfc, parseQuestionFile, partitionBySources } from "./questions.mjs";
import { ARM_LABELS } from "./arms.mjs";
import { needsJudge, verdictOf } from "./verdict.mjs";
import { isStaleQuestion, summarize } from "./metrics.mjs";
import { VERDICT_LABELS, renderReport, renderScoreboard } from "./report.mjs";
import { InfraError, LlmContextError } from "./llm.mjs";
import { solveOne } from "./solve.mjs";
import { JudgeFormatError, judgeOne } from "./judge.mjs";

// 운영자가 고쳐야 시작할 수 있는 문제. 스택 없이 한 줄로 알린다.
export class SetupError extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupError";
  }
}

// 이 측정이 부를 수 있는 MCP 도구 전부. 모두 읽기 도구다.
export const READ_TOOLS = ["list_spaces", "list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"];

const ARMS = Object.keys(ARM_LABELS);
const FILES = { meta: "meta.json", answers: "answers.jsonl", verdicts: "verdicts.jsonl", report: "report.md", summary: "summary.json" };
const JUDGED = new Set(["correct", "incomplete", "wrong"]);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// ---- 준비 ----

// 도구 결과를 JSON으로 읽는다. get_page의 404는 null, 그 밖의 도구 오류는 도구 이름과 첫 줄로 던진다.
async function callJson(mcp, name, args) {
  const res = await mcp.callTool(name, args);
  if (!res.isError) return JSON.parse(res.text);
  const first = String(res.text).split("\n", 1)[0];
  if (name === "get_page" && first === "요청 실패 (HTTP 404)") return null;
  throw new Error(`${name}: ${first}`);
}

export async function buildCtx({ mcp, space, questions }) {
  const { spaces = [] } = await callJson(mcp, "list_spaces", {});
  const mine = spaces.find((s) => s.key === space);
  if (!mine) throw new SetupError(`이 토큰으로는 ${space} 스페이스를 읽을 수 없습니다.`);
  if (mine.role !== "viewer") {
    throw new SetupError(`읽기 전용 토큰이 아닙니다(역할: ${mine.role}). 측정은 읽기 전용 토큰으로만 돕니다.`);
  }

  const pages = [];
  let roles = [];
  for (let offset = 0; offset != null; ) {
    const body = await callJson(mcp, "list_wiki_pages", { space, limit: 100, offset });
    pages.push(...(body.pages ?? []));
    roles = [body.overview, body.rules];
    offset = body.nextOffset ?? null;
  }

  const ctx = {
    space,
    wikiSources: new Map(),
    wikiPageSlugs: new Set(),
    roleSlugs: new Set(roles.filter((s) => typeof s === "string" && s !== "").map(nfc)),
    changedSources: new Set(),
    sourceDocs: new Map(),
  };
  for (const page of pages) {
    const slug = nfc(page.slug);
    ctx.wikiPageSlugs.add(`wiki-${slug}`);
    const body = await callJson(mcp, "get_wiki_page", { space, slug: page.slug });
    const sources = (body.sources ?? []).map((s) => ({ slug: nfc(s.slug), changed: s.changed === true }));
    ctx.wikiSources.set(slug, sources);
    for (const s of sources) if (s.changed) ctx.changedSources.add(s.slug);
  }
  for (const question of questions) {
    for (const source of question.sources ?? []) {
      const key = nfc(source.slug);
      if (ctx.sourceDocs.has(key)) continue;
      const doc = await callJson(mcp, "get_page", { space, slug: source.slug });
      ctx.sourceDocs.set(key, doc && { title: doc.title, content: doc.content, version: doc.version });
    }
  }
  return ctx;
}

const sourceVersions = (ctx) => new Map([...ctx.sourceDocs].map(([slug, doc]) => [slug, doc ? doc.version : null]));

// meta.json에는 Map과 Set을 배열로, 원문은 본문 없이 적는다.
function ctxToJson(ctx) {
  return {
    space: ctx.space,
    wikiSources: [...ctx.wikiSources],
    wikiPageSlugs: [...ctx.wikiPageSlugs],
    roleSlugs: [...ctx.roleSlugs],
    changedSources: [...ctx.changedSources],
    sourceDocs: [...ctx.sourceDocs].map(([slug, doc]) => ({ slug, title: doc?.title ?? null, version: doc?.version ?? null })),
  };
}

function ctxFromJson(json) {
  return {
    space: json.space,
    wikiSources: new Map(json.wikiSources),
    wikiPageSlugs: new Set(json.wikiPageSlugs),
    roleSlugs: new Set(json.roleSlugs),
    changedSources: new Set(json.changedSources),
    sourceDocs: new Map(json.sourceDocs.map((d) => [d.slug, d.version == null ? null : { title: d.title, version: d.version }])),
  };
}

// ---- 실행 폴더 ----

export function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const value = JSON.parse(line);
      return isObject(value) ? [value] : [];
    } catch {
      return [];
    }
  });
}

const appendLine = (file, value) => appendFileSync(file, `${JSON.stringify(value)}\n`);

// 쓰다 만 마지막 줄 뒤에 다음 줄이 붙지 않게, 줄바꿈 없이 끝난 파일에 줄바꿈을 채운다.
function closeCutLine(file) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  if (text !== "" && !text.endsWith("\n")) appendFileSync(file, "\n");
}

const pairKey = (qid, arm) => `${qid}\n${arm}`;

// 같은 (qid, arm)이 여러 줄이면 마지막 줄이 유효하다.
function latestByPair(rows) {
  const map = new Map();
  for (const row of rows) map.set(pairKey(row.qid, row.arm), row);
  return map;
}

function readMeta(runDir) {
  const file = join(runDir, FILES.meta);
  if (!existsSync(file)) throw new SetupError(`실행 폴더에 meta.json이 없습니다: ${runDir}`);
  return JSON.parse(readFileSync(file, "utf8"));
}

const two = (n) => String(n).padStart(2, "0");
const stamp = (d) =>
  `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

function makeRunDir(runRoot, date) {
  mkdirSync(runRoot, { recursive: true });
  const base = stamp(date);
  for (let i = 1; ; i++) {
    const runId = i === 1 ? base : `${base}-${i}`;
    try {
      mkdirSync(join(runRoot, runId));
      return runId;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
}

function isInside(root, dir) {
  const rel = relative(resolve(root), resolve(dir));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

// 실행 폴더의 파일만으로 요약을 만들고 report.md와 summary.json을 다시 쓴다.
export function rebuildReport(runDir) {
  const meta = readMeta(runDir);
  const records = latestByPair(readJsonl(join(runDir, FILES.answers)));
  const verdicts = latestByPair(readJsonl(join(runDir, FILES.verdicts)));
  const summary = summarize({
    meta, questions: meta.questions, records: [...records.values()], verdicts: [...verdicts.values()],
    ctx: ctxFromJson(meta.ctx), removed: meta.removed,
  });
  const pairs = meta.questions.flatMap((q) => meta.arms.map((arm) => pairKey(q.id, arm)));
  summary.pending = pairs.filter((key) => !records.has(key)).length;
  const wrong = summary.wrong.map((w) => ({ ...w, answer: records.get(pairKey(w.qid, w.arm))?.answer }));
  writeFileSync(join(runDir, FILES.report), renderReport(summary, wrong));
  writeFileSync(join(runDir, FILES.summary), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

// ---- 실행 ----

// items를 size개씩 동시에 돌린다. canTake()가 거짓이면 새 항목을 꺼내지 않고 true(멈춤)를 돌려준다.
async function pool(items, size, work, canTake = () => true) {
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (next < items.length && !stopped) {
      if (!canTake()) {
        stopped = true;
        break;
      }
      await work(items[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return stopped;
}

export function parseUntil(text, now) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text).trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) {
    throw new Error(`끝 시각은 HH:MM(00:00~23:59) 형식이어야 합니다: ${text}`);
  }
  const at = new Date(now);
  at.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (at <= now) {
    at.setDate(at.getDate() + 1);
    at.setHours(Number(m[1]), Number(m[2]), 0, 0);
  }
  return at;
}

// 새 실행이면 폴더를 만들고, 이어 돌리기면 기존 폴더의 meta.json을 확인한다. 둘 다 새 Ctx로 meta.json을 쓴다.
async function prepareRun({ questionFile, arms, limit, resumeDir, runRoot, mcp, llm, judgeLlm, out, now }) {
  let raw;
  try {
    raw = readFileSync(questionFile);
  } catch {
    throw new SetupError(`질문 파일을 읽을 수 없습니다: ${questionFile}`);
  }
  const sha = createHash("sha256").update(raw).digest("hex");
  const file = parseQuestionFile(raw.toString("utf8"));

  let old = null;
  if (resumeDir) {
    if (!isInside(runRoot, resumeDir)) throw new SetupError(`이어 돌릴 실행 폴더는 ${runRoot} 아래에 있어야 합니다.`);
    old = readMeta(resumeDir);
    if (old.questionFileSha256 !== sha) {
      throw new SetupError("질문 파일이 실행을 시작할 때와 달라졌습니다. 새 실행으로 시작하세요.");
    }
    if (arms && ARMS.filter((a) => arms.includes(a)).join(",") !== old.arms.join(",")) {
      out(`이어 돌리기: 방식은 처음 실행대로 ${old.arms.join(",")}를 씁니다.`);
    }
  }

  const ctx = await buildCtx({ mcp, space: file.space, questions: file.questions });
  const { runnable, removed } = partitionBySources(file.questions, sourceVersions(ctx));
  const runLimit = old ? old.limit : (limit ?? null);
  const questions = runLimit == null ? runnable : runnable.slice(0, runLimit);

  let runDir = resumeDir;
  let meta;
  if (old) {
    meta = { ...old, removed, questions, ctx: ctxToJson(ctx) };
  } else {
    const startedAt = now();
    const runId = makeRunDir(runRoot, startedAt);
    runDir = join(runRoot, runId);
    meta = {
      runId, space: file.space, model: llm.model, judgeModel: judgeLlm.model,
      arms: ARMS.filter((a) => (arms ?? ARMS).includes(a)), limit: runLimit,
      questionFile, questionFileSha256: sha, startedAt: startedAt.toISOString(),
      removed, questions, ctx: ctxToJson(ctx),
    };
  }
  writeFileSync(join(runDir, FILES.meta), `${JSON.stringify(meta, null, 2)}\n`);
  return { runDir, meta, ctx, questions, resumed: Boolean(old) };
}

// 저장된 판정이 이 레코드에 맞는 최종 판정인가. 아니면(없음, unjudged, 예전 레코드의 판정) 다시 매긴다.
function verdictIsCurrent(question, record, verdict) {
  if (!verdict) return false;
  if (needsJudge(question, record)) return JUDGED.has(verdict.verdict);
  return verdict.verdict === verdictOf(question, record, null);
}

export async function runEval({
  questionFile, arms, limit, resumeDir, concurrency = 4, maxToolCalls = 20, runRoot,
  mcp, llm, judgeLlm, out, until = null, now = () => new Date(),
}) {
  const { runDir, meta, ctx, questions, resumed } = await prepareRun({
    questionFile, arms, limit, resumeDir, runRoot, mcp, llm, judgeLlm, out, now,
  });
  const answersFile = join(runDir, FILES.answers);
  const verdictsFile = join(runDir, FILES.verdicts);
  closeCutLine(answersFile);
  closeCutLine(verdictsFile);

  async function solve(question, arm) {
    const startedAt = Date.now();
    try {
      return await solveOne({ question, arm, ctx, llm, mcp, maxToolCalls });
    } catch (e) {
      out(`오류: ${question.id} · ${ARM_LABELS[arm]} · ${e.message}`);
      return {
        qid: question.id, arm, status: "infra", infra: "internal", calls: [], usage: null,
        model: llm.model, at: new Date(startedAt).toISOString(), ms: Date.now() - startedAt,
      };
    }
  }

  async function judge(question, record) {
    let judgment = null;
    if (needsJudge(question, record)) {
      const sources = question.sources.map((s) => {
        const doc = ctx.sourceDocs.get(nfc(s.slug));
        return { slug: s.slug, title: doc.title, content: doc.content };
      });
      try {
        judgment = await judgeOne({ question, answer: record.answer, sources, llm: judgeLlm });
      } catch (e) {
        const expected = e instanceof JudgeFormatError || e instanceof InfraError || e instanceof LlmContextError;
        if (!expected) out(`채점 오류: ${question.id} · ${ARM_LABELS[record.arm]} · ${e.message}`);
      }
    }
    const verdict = verdictOf(question, record, judgment);
    const detail = judgment ? { points: judgment.points, contradicts: judgment.contradicts, note: judgment.note } : {};
    appendLine(verdictsFile, {
      qid: question.id, arm: record.arm, verdict, ...detail, judgeModel: judgeLlm.model, at: new Date().toISOString(),
    });
    return verdict;
  }

  const records = latestByPair(readJsonl(answersFile));
  const verdicts = latestByPair(readJsonl(verdictsFile));
  const pairs = questions.flatMap((question) => meta.arms.map((arm) => ({ question, arm, key: pairKey(question.id, arm) })));
  const isDone = (p) => records.has(p.key) && records.get(p.key).status !== "infra";
  const todo = pairs.filter((p) => !isDone(p));
  const rejudge = pairs.filter((p) => isDone(p) && !verdictIsCurrent(p.question, records.get(p.key), verdicts.get(p.key)));

  out(`실행 폴더: ${runDir}`);
  if (resumed) out(`이어 돌리기: 끝난 ${pairs.length - todo.length}개는 건너뛰고 ${todo.length}개를 풉니다.`);

  await pool(rejudge, concurrency, async ({ question, arm, key }) => {
    const verdict = await judge(question, records.get(key));
    out(`[다시 채점] ${question.id} · ${ARM_LABELS[arm]} · ${VERDICT_LABELS[verdict]}`);
  });

  let finished = 0;
  const stopped = await pool(todo, concurrency, async ({ question, arm }) => {
    const record = await solve(question, arm);
    appendLine(answersFile, record);
    const verdict = await judge(question, record);
    finished += 1;
    out(`[${finished}/${todo.length}] ${question.id} · ${ARM_LABELS[arm]} · ${VERDICT_LABELS[verdict]}`);
  }, () => !(until && now() >= until));

  const summary = rebuildReport(runDir);
  for (const line of renderScoreboard(summary).trimEnd().split("\n")) out(line);
  if (stopped) out(`이어서 돌리려면: node scripts/wiki-eval/eval.mjs run ${questionFile} --resume ${runDir}`);
  return { runDir, summary };
}

// ---- 설정 확인 ----

const PING_TOOL = {
  type: "function",
  function: { name: "ping", description: "연결 시험용 도구입니다. 인자가 없습니다.", parameters: { type: "object", properties: {} } },
};

function previewLines(questions, ctx) {
  const { runnable, removed } = partitionBySources(questions, sourceVersions(ctx));
  const lines = [`뺀 질문: 근거 원문이 없어짐 ${removed.missing.length} · 근거 원문이 바뀜 ${removed.changed.length}`];
  const parts = [];
  if (removed.missing.length) parts.push(`없어짐: ${removed.missing.map((r) => r.id).join(", ")}`);
  if (removed.changed.length) parts.push(`바뀜: ${removed.changed.map((r) => r.id).join(", ")}`);
  if (parts.length) lines.push(`  ${parts.join(" · ")}`);
  const stale = runnable.filter((q) => q.expect === "answer" && isStaleQuestion(q, ctx)).map((q) => q.id);
  lines.push(stale.length ? `뒤처진 위키 질문 ${stale.length}개: ${stale.join(", ")}` : "뒤처진 위키 질문 0개");
  return lines;
}

// 한 단계마다 "통과:" 또는 "실패:"로 한 줄을 찍는다. 한 단계가 실패해도 이어지는 독립된 단계는 한다.
// mcp가 null이면(연결 실패) mcpError의 메시지를 알린다.
export async function checkSetup({ questionFile, mcp, llm, out, mcpError = null }) {
  let ok = true;
  const fail = (text) => {
    ok = false;
    out(`실패: ${text}`);
  };

  let file = null;
  try {
    file = parseQuestionFile(readFileSync(questionFile, "utf8"));
    out(`통과: 질문 파일 (질문 ${file.questions.length}개)`);
  } catch (e) {
    if (!(e instanceof QuestionFileError)) fail(`질문 파일을 읽을 수 없습니다 (${questionFile})`);
    else {
      fail(`질문 파일이 올바르지 않습니다 (${e.errors.length}건)`);
      for (const problem of e.errors) out(`  - ${problem}`);
    }
  }

  if (!mcp) fail(`MCP 연결: ${mcpError?.message ?? "연결하지 못했습니다"}`);
  else {
    let ctx = null;
    if (file) {
      try {
        ctx = await buildCtx({ mcp, space: file.space, questions: file.questions });
        out(`통과: MCP 연결, 읽기 전용 토큰 (${file.space})`);
      } catch (e) {
        fail(e.message);
      }
    }
    const names = new Set(mcp.tools.map((t) => t.name));
    const missing = READ_TOOLS.filter((name) => !names.has(name));
    if (missing.length) fail(`읽기 도구가 없습니다: ${missing.join(", ")}`);
    else out(`통과: 읽기 도구 ${READ_TOOLS.length}개`);
    if (ctx) for (const line of previewLines(file.questions, ctx)) out(line);
  }

  try {
    const { message } = await llm.chat({ messages: [{ role: "user", content: "ping 도구를 호출하세요." }], tools: [PING_TOOL] });
    if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) out(`통과: LLM 도구 호출 (${llm.model})`);
    else fail("LLM 엔드포인트가 도구 호출을 돌려주지 않았습니다.");
  } catch (e) {
    fail(e instanceof InfraError ? `LLM 엔드포인트 오류 (${e.kind}): ${e.message}` : `LLM 엔드포인트 오류: ${e.message}`);
  }
  return ok;
}
