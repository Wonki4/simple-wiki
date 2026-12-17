// 실행 조립: 위키에서 실행 맥락(Ctx)을 만들고, (질문, 방식)을 풀고 채점해 실행 폴더에 쌓고, 점수표를 쓴다.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nfc, parseQuestionFile, partitionBySources } from "./questions.mjs";
import { ARM_LABELS, ARM_TOOLS } from "./arms.mjs";
import { needsJudge, verdictOf } from "./verdict.mjs";
import { summarize } from "./metrics.mjs";
import { VERDICT_LABELS, renderReport, renderScoreboard } from "./report.mjs";
import { InfraError, LlmContextError } from "./llm.mjs";
import { solveOne } from "./solve.mjs";
import { JudgeFormatError, judgeOne } from "./judge.mjs";
import { appendLedger, ledgerLines, readLedgerState, writtenPairs } from "./ledger.mjs";
import {
  FILES, SetupError, appendLine, closeCutLine, ctxFromJson, ctxToJson, latestByPair, makeRunDir, pairKey, readJsonl, readMeta,
  requireUnderRunRoot, writeMeta, writeReport,
} from "./runfiles.mjs";

export { readJsonl, SetupError };

export { READ_TOOLS } from "./mcp.mjs";

const ARMS = Object.keys(ARM_LABELS);
const DEFAULT_MAX_TOOL_CALLS = 20;
const JUDGED = new Set(["correct", "incomplete", "wrong"]);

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

export const sourceVersions = (ctx) => new Map([...ctx.sourceDocs].map(([slug, doc]) => [slug, doc ? doc.version : null]));

// ---- 실행 폴더 ----

function requireMeta(runDir) {
  const meta = readMeta(runDir);
  if (!meta) throw new SetupError(`실행 폴더에 meta.json이 없습니다: ${runDir}`);
  return meta;
}

// 실행 폴더의 파일만으로 요약을 만들고 report.md와 summary.json을 다시 쓴다.
export function rebuildReport(runDir) {
  const meta = requireMeta(runDir);
  const records = latestByPair(readJsonl(join(runDir, FILES.answers)));
  const verdicts = latestByPair(readJsonl(join(runDir, FILES.verdicts)));
  const summary = summarize({
    meta, questions: meta.questions, records: [...records.values()], verdicts: [...verdicts.values()],
    ctx: ctxFromJson(meta.ctx), removed: meta.removed,
  });
  const pairs = meta.questions.flatMap((q) => meta.arms.map((arm) => pairKey(q.id, arm)));
  summary.pending = pairs.filter((key) => !records.has(key)).length;
  const wrong = summary.wrong.map((w) => ({ ...w, answer: records.get(pairKey(w.qid, w.arm))?.answer }));
  writeReport(runDir, renderReport(summary, wrong), summary);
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

// 고른 방식이 쓰는 도구 가운데 서버에 없는 것.
function missingTools(arms, mcp) {
  const offered = new Set((mcp.tools ?? []).map((t) => t.name));
  return [...new Set(arms.flatMap((arm) => ARM_TOOLS[arm]))].filter((name) => !offered.has(name));
}

// 새 실행이면 폴더를 만들고, 이어 돌리기면 기존 폴더의 meta.json을 확인한다. 둘 다 새 Ctx로 meta.json을 쓴다.
async function prepareRun({ questionFile, arms, limit, maxToolCalls, resumeDir, runRoot, mcp, llm, judgeLlm, out, now }) {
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
    requireUnderRunRoot(runRoot, resumeDir);
    old = requireMeta(resumeDir);
    if (old.questionFileSha256 !== sha) {
      throw new SetupError("질문 파일이 실행을 시작할 때와 달라졌습니다. 새 실행으로 시작하세요.");
    }
    const changed = [];
    if (old.model !== llm.model) changed.push(`답 모델: 처음 ${old.model}, 지금 ${llm.model}`);
    if (old.judgeModel !== judgeLlm.model) changed.push(`채점 모델: 처음 ${old.judgeModel}, 지금 ${judgeLlm.model}`);
    if (changed.length) {
      throw new SetupError(`모델이 처음 실행과 다릅니다 (${changed.join(" · ")}). 이어 돌리지 말고 새 실행으로 시작하세요.`);
    }
    if (arms && ARMS.filter((a) => arms.includes(a)).join(",") !== old.arms.join(",")) {
      out(`이어 돌리기: 방식은 처음 실행대로 ${old.arms.join(",")}를 씁니다.`);
    }
    if (old.maxToolCalls != null && maxToolCalls != null && maxToolCalls !== old.maxToolCalls) {
      out(`이어 돌리기: 도구 호출 한도는 처음 실행대로 ${old.maxToolCalls}회를 씁니다.`);
    }
  }

  const runArms = old ? old.arms : ARMS.filter((a) => (arms ?? ARMS).includes(a));
  const missing = missingTools(runArms, mcp);
  if (missing.length) throw new SetupError(`MCP 서버에 고른 방식이 쓰는 도구가 없습니다: ${missing.join(", ")}`);
  const runMaxToolCalls = old?.maxToolCalls ?? maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;

  const ctx = await buildCtx({ mcp, space: file.space, questions: file.questions });
  const { runnable, removed } = partitionBySources(file.questions, sourceVersions(ctx));
  const runLimit = old ? old.limit : (limit ?? null);
  const questions = runLimit == null ? runnable : runnable.slice(0, runLimit);

  let runDir = resumeDir;
  let meta;
  if (old) {
    meta = { ...old, maxToolCalls: runMaxToolCalls, removed, questions, ctx: ctxToJson(ctx) };
  } else {
    const startedAt = now();
    const runId = makeRunDir(runRoot, startedAt);
    runDir = join(runRoot, runId);
    meta = {
      runId, space: file.space, model: llm.model, judgeModel: judgeLlm.model,
      arms: runArms, limit: runLimit, maxToolCalls: runMaxToolCalls,
      questionFile, questionFileSha256: sha, startedAt: startedAt.toISOString(),
      removed, questions, ctx: ctxToJson(ctx),
    };
  }
  writeMeta(runDir, meta);
  return { runDir, meta, ctx, questions, resumed: Boolean(old) };
}

// 저장된 판정이 이 레코드에 맞는 최종 판정인가. 아니면(없음, unjudged, 예전 레코드의 판정) 다시 매긴다.
function verdictIsCurrent(question, record, verdict) {
  if (!verdict) return false;
  if (needsJudge(question, record)) return JUDGED.has(verdict.verdict);
  return verdict.verdict === verdictOf(question, record, null);
}

const two = (n) => String(n).padStart(2, "0");
const localMinute = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;

// maxToolCalls: 주지 않으면 새 실행은 20, 이어 돌리기는 meta.json의 값.
export async function runEval({
  questionFile, arms, limit, resumeDir, concurrency = 4, maxToolCalls, runRoot,
  mcp, llm, judgeLlm, out, until = null, now = () => new Date(), onStart, onProgress, shouldStop,
}) {
  const { runDir, meta, ctx, questions, resumed } = await prepareRun({
    questionFile, arms, limit, maxToolCalls, resumeDir, runRoot, mcp, llm, judgeLlm, out, now,
  });
  const callLimit = meta.maxToolCalls;
  const answersFile = join(runDir, FILES.answers);
  const verdictsFile = join(runDir, FILES.verdicts);
  closeCutLine(answersFile);
  closeCutLine(verdictsFile);

  async function solve(question, arm) {
    const startedAt = Date.now();
    try {
      return await solveOne({ question, arm, ctx, llm, mcp, maxToolCalls: callLimit });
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
  if (until) out(`끝 시각: ${localMinute(until)}`);
  if (resumed) out(`이어 돌리기: 끝난 ${pairs.length - todo.length}개는 건너뛰고 ${todo.length}개를 풉니다.`);

  if (onStart) {
    try {
      await onStart({ runDir, meta, total: pairs.length, done: pairs.length - todo.length });
    } catch (e) {
      out(`시작 알림 오류: ${e.message}`);
    }
  }

  const beforeEnd = () => !(until && now() >= until) && !shouldStop?.();
  const rejudgeStopped = await pool(rejudge, concurrency, async ({ question, arm, key }) => {
    const verdict = await judge(question, records.get(key));
    out(`[다시 채점] ${question.id} · ${ARM_LABELS[arm]} · ${VERDICT_LABELS[verdict]}`);
  }, beforeEnd);

  // 진행 알림은 기다리지 않고, 던지거나 거절해도 실행에 영향이 없다.
  const notifyProgress = (p) => {
    if (!onProgress) return;
    try {
      Promise.resolve(onProgress(p)).catch(() => {});
    } catch {}
  };
  let finished = 0;
  const solveStopped = await pool(todo, concurrency, async ({ question, arm }) => {
    const record = await solve(question, arm);
    appendLine(answersFile, record);
    const verdict = await judge(question, record);
    finished += 1;
    notifyProgress({ done: pairs.length - todo.length + finished, total: pairs.length });
    out(`[${finished}/${todo.length}] ${question.id} · ${ARM_LABELS[arm]} · ${VERDICT_LABELS[verdict]}`);
  }, beforeEnd);
  const stopped = rejudgeStopped || solveStopped;

  const summary = rebuildReport(runDir);
  for (const line of renderScoreboard(summary).trimEnd().split("\n")) out(line);
  const ledgerPath = join(runRoot, "ledger", `${encodeURIComponent(ctx.space)}.jsonl`);
  const previous = readLedgerState(ledgerPath, meta.model);
  const already = writtenPairs(ledgerPath, meta.runId);
  const fresh = ledgerLines({
    runId: meta.runId, at: now().toISOString(), model: meta.model, questions,
    records: latestByPair(readJsonl(answersFile)), verdicts: latestByPair(readJsonl(verdictsFile)), ctx, previous,
  }).filter((l) => !already.has(`${l.qid}|${l.arm}`));
  appendLedger(ledgerPath, fresh);
  if (fresh.length > 0) out(`누적 파일에 ${fresh.length}줄 덧붙임: ${ledgerPath}`);
  out(`결과 파일: ${join(runDir, FILES.report)}`);
  // 끝 시각에 멈췄거나, 기반 오류·채점 실패가 남았으면 이어 돌려서 마저 끝낼 수 있다.
  const leftover = Object.values(summary.arms).some((e) => e.infra > 0 || e.unjudged > 0);
  if (stopped || summary.pending > 0 || leftover) {
    out(`이어서 돌리려면: node scripts/wiki-eval/eval.mjs run ${questionFile} --resume ${runDir}`);
  }
  return { runDir, summary, stopped };
}
