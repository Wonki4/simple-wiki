// 실행 폴더 -> 위키에 올릴 JSON 내용. 폴더를 읽기만 하고 네트워크는 쓰지 않는다.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARM_LABELS } from "./arms.mjs";
import { CAUSE_LABELS, VERDICT_LABELS, scoreboardView } from "./report.mjs";
import { FILES, latestByPair, pairKey, readJsonl, readMeta } from "./runfiles.mjs";

export const ANSWER_CHARS = 4000; // 답 글 한도. 넘으면 자르고 끝에 "…"
export const QUESTION_CHARS = 500; // 질문 글 한도. 같은 방식
export const WRONG_MAX = 2000; // 한 번에 싣는 틀린 답의 수
export const PAYLOAD_BYTES = 6_000_000; // 결과 요청 본문의 한도(UTF-8 바이트)
const FAILURE_CHARS = 500;

// 글자 수는 유니코드 코드 포인트로 센다.
function clip(text, max) {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

export function runStatus({ summary, stopped }) {
  const arms = Object.values(summary.arms ?? {});
  const bad = arms.some((a) => a.infra > 0 || a.unjudged > 0);
  return stopped || summary.pending > 0 || bad ? "partial" : "done";
}

// manual은 questionSetId 열쇠를 아예 넣지 않는다(서버가 거절한다). auto는 questionSetId와 함께만 받는다.
export function startPayload({ key, meta, total, done, trigger = "manual", questionSetId = null }) {
  return {
    key, space: meta.space, trigger, runId: meta.runId, startedAt: meta.startedAt,
    model: meta.model, judgeModel: meta.judgeModel, arms: meta.arms,
    questionCount: meta.questions.length, questionSha256: meta.questionFileSha256, total, done,
    ...(trigger === "auto" && { questionSetId }),
  };
}

function usageOf(records) {
  let promptTokens = 0;
  let completionTokens = 0;
  let any = false;
  for (const r of records) {
    if (!r.usage) continue;
    any = true;
    promptTokens += r.usage.prompt_tokens ?? 0;
    completionTokens += r.usage.completion_tokens ?? 0;
  }
  return any ? { promptTokens, completionTokens } : null;
}

// 앞에서 WRONG_MAX개까지만 싣고, 본문이 한도를 넘으면 뒤쪽 항목부터 answer를 비운다.
function fitWrong(payload) {
  let bytes = Buffer.byteLength(JSON.stringify(payload));
  for (let i = payload.wrong.length - 1; i >= 0 && bytes > PAYLOAD_BYTES; i--) {
    const item = payload.wrong[i];
    if (item.answer === null) continue;
    bytes -= Buffer.byteLength(JSON.stringify(item.answer)) - Buffer.byteLength("null");
    item.answer = null;
  }
}

// 실행 폴더에 적힌 가장 늦은 시각(ISO). 답 줄은 시작 시각 + 걸린 ms, 채점 줄은 그 시각. 없으면 null.
// 나중에 올려도 걸린 시간이 올린 시각이 아니라 측정이 끝난 시각으로 잡히게 한다.
function finishedAtOf(answers, verdicts) {
  let latest = -Infinity;
  const see = (t) => { if (Number.isFinite(t) && t > latest) latest = t; };
  for (const a of answers) see(Date.parse(a.at) + (typeof a.ms === "number" ? a.ms : NaN));
  for (const v of verdicts) see(Date.parse(v.at));
  return latest === -Infinity ? null : new Date(latest).toISOString();
}

export function resultPayload({ runDir, summary, status }) {
  const meta = readMeta(runDir);
  const answers = readJsonl(join(runDir, FILES.answers));
  const records = latestByPair(answers);
  const questions = new Map(meta.questions.map((q) => [q.id, q]));
  const total = meta.questions.length * meta.arms.length;
  const wrong = summary.wrong.slice(0, WRONG_MAX).map((w) => {
    const answer = records.get(pairKey(w.qid, w.arm))?.answer;
    return {
      qid: w.qid,
      question: clip(questions.get(w.qid)?.question ?? "", QUESTION_CHARS),
      arm: w.arm,
      armLabel: ARM_LABELS[w.arm] ?? w.arm,
      verdict: w.verdict,
      verdictLabel: VERDICT_LABELS[w.verdict] ?? w.verdict,
      cause: w.cause ?? null,
      causeLabel: w.cause ? (CAUSE_LABELS[w.cause] ?? w.cause) : null,
      answer: typeof answer === "string" ? clip(answer, ANSWER_CHARS) : null,
    };
  });
  const payload = {
    status, failure: null, done: total - summary.pending, total, summary, board: scoreboardView(summary),
    wrong, wrongTotal: summary.wrong.length, usage: usageOf(records.values()),
    finishedAt: finishedAtOf(answers, readJsonl(join(runDir, FILES.verdicts))),
  };
  fitWrong(payload);
  return payload;
}

export function failedPayload({ failure, done, total }) {
  return {
    status: "failed", failure: [...String(failure).replace(/\r\n|\r|\n/g, " ")].slice(0, FAILURE_CHARS).join(""),
    done, total, summary: null, board: null, wrong: [], wrongTotal: 0, usage: null, finishedAt: null,
  };
}

// ---- 위키에 올리기 ----

const REQUEST_TIMEOUT_MS = 30_000;
const PUBLISH_FILE = "publish.json";

// 응답 코드가 4xx면 다시 해 봐야 소용없다.
class PublishError extends Error {
  constructor(message, retryable, status = null) {
    super(message);
    this.retryable = retryable;
    this.status = status; // HTTP 응답 코드. 응답이 없으면 null
  }
}

// finishOnce가 호출한 쪽에 알리는 기준: 연결 실패, 5xx, 408, 429만 나중에 다시 해 볼 만하다.
const isTransient = (status) => status === 408 || status === 429 || status >= 500;

// 위키의 측정 API에 실행을 올린다. 올리지 못해도 던지지 않는다(실행 자체를 막지 않는다).
// 토큰과 위키 주소는 publish.json에도, 오류 글에도 넣지 않는다.
export function createPublisher({
  wikiUrl, token, out, fetchImpl = fetch, now = Date.now, minIntervalMs = 10_000, attempts = 3, retryDelayMs = 2_000,
  trigger = "manual", questionSetId = null,
}) {
  let state = null; // { key, id } of the run folder in use
  let stateDir = null;
  let startedOnce = false;
  let lastProgressAt = null;
  let counts = { done: 0, total: 0 }; // 마지막으로 아는 진행 수. 실패를 알릴 때 쓴다

  async function post(path, body) {
    let res;
    try {
      res = await fetchImpl(`${wikiUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new PublishError("연결 실패", true);
    }
    let json = null;
    try {
      json = await res.json();
    } catch {}
    if (!res.ok) {
      const detail = typeof json?.error === "string" ? ` ${json.error}` : "";
      throw new PublishError(`HTTP ${res.status}${detail}`, res.status >= 500, res.status);
    }
    return json;
  }

  function loadState(runDir) {
    const file = join(runDir, PUBLISH_FILE);
    if (!state || stateDir !== runDir) {
      let saved = null;
      if (existsSync(file)) {
        try {
          saved = JSON.parse(readFileSync(file, "utf8"));
        } catch {}
      }
      state = { key: typeof saved?.key === "string" ? saved.key : randomUUID(), id: typeof saved?.id === "string" ? saved.id : null };
      stateDir = runDir;
      if (!saved) save();
    }
    return state;
  }
  function save() {
    writeFileSync(join(stateDir, PUBLISH_FILE), `${JSON.stringify({ key: state.key, id: state.id }, null, 2)}\n`);
  }

  // 실행 줄을 열고(없으면 만들고) id를 적는다. 실패하면 던진다.
  async function open({ runDir, meta, total, done }) {
    const s = loadState(runDir);
    counts = { done, total };
    const res = await post("/api/eval/runs", startPayload({ key: s.key, meta, total, done, trigger, questionSetId }));
    if (typeof res?.id !== "string") throw new PublishError("응답에 id가 없습니다", false);
    s.id = res.id;
    save();
    startedOnce = true;
  }

  async function start(args) {
    try {
      await open(args);
    } catch (e) {
      out(`이력에 올리지 못했습니다(시작): ${e.message}`);
    }
  }

  // 진행 알림과 beat가 같은 간격 제한을 쓴다.
  function sendProgress({ done, total }) {
    if (!state?.id) return;
    const at = now();
    if (lastProgressAt !== null && at - lastProgressAt < minIntervalMs) return;
    lastProgressAt = at;
    post(`/api/eval/runs/${encodeURIComponent(state.id)}/progress`, { done, total }).catch(() => {});
  }

  function progress({ done, total }) {
    counts = { done, total };
    sendProgress(counts);
  }

  // 마지막으로 아는 진행 수를 다시 보낸다. 올린 줄이 없거나 진행 수를 모르면 아무것도 하지 않는다.
  function beat() {
    try {
      if (counts.total > 0) sendProgress(counts);
    } catch {}
  }

  const runId = () => state?.id ?? null;

  async function finish({ runDir, summary, status }) {
    const payload = resultPayload({ runDir, summary, status });
    try {
      if (!state?.id) {
        await open({ runDir, meta: readMeta(runDir), total: payload.total, done: payload.done });
      }
      let lastError;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          await post(`/api/eval/runs/${encodeURIComponent(state.id)}/result`, payload);
          out(`이력에 올림: ${wikiUrl}/eval?run=${state.id}`);
          return true;
        } catch (e) {
          lastError = e;
          if (!e.retryable || attempt === attempts) break;
          if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        }
      }
      throw lastError;
    } catch (e) {
      out(`이력에 올리지 못했습니다: ${e.message}`);
      out(`다시 올리려면: node scripts/wiki-eval/eval.mjs publish ${runDir}`);
      return false;
    }
  }

  async function fail(failure) {
    if (!startedOnce || !state?.id) return;
    try {
      await post(`/api/eval/runs/${encodeURIComponent(state.id)}/result`, failedPayload({ failure, ...counts }));
    } catch {}
  }

  // 결과를 한 번만 시도해 올린다. 던지지 않고 아무 글도 찍지 않는다.
  async function finishOnce({ runDir, summary, status }) {
    try {
      const payload = resultPayload({ runDir, summary, status });
      if (!state?.id) {
        await open({ runDir, meta: readMeta(runDir), total: payload.total, done: payload.done });
      }
      await post(`/api/eval/runs/${encodeURIComponent(state.id)}/result`, payload);
      return { ok: true };
    } catch (e) {
      const retryable = e instanceof PublishError ? (e.status === null ? e.retryable : isTransient(e.status)) : false;
      return { ok: false, retryable, message: e instanceof PublishError ? e.message : String(e?.message ?? e) };
    }
  }

  return { start, progress, finish, fail, finishOnce, beat, runId };
}
