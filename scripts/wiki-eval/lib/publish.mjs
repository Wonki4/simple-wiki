// 실행 폴더 -> 위키에 올릴 JSON 내용. 폴더를 읽기만 하고 네트워크는 쓰지 않는다.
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

export function startPayload({ key, meta, total, done }) {
  return {
    key, space: meta.space, trigger: "manual", runId: meta.runId, startedAt: meta.startedAt,
    model: meta.model, judgeModel: meta.judgeModel, arms: meta.arms,
    questionCount: meta.questions.length, questionSha256: meta.questionFileSha256, total, done,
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

export function resultPayload({ runDir, summary, status }) {
  const meta = readMeta(runDir);
  const records = latestByPair(readJsonl(join(runDir, FILES.answers)));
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
  };
  fitWrong(payload);
  return payload;
}

export function failedPayload({ failure, done, total }) {
  return {
    status: "failed", failure: [...String(failure).replace(/\r\n|\r|\n/g, " ")].slice(0, FAILURE_CHARS).join(""),
    done, total, summary: null, board: null, wrong: [], wrongTotal: 0, usage: null,
  };
}
