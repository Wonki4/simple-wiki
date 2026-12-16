// 실행을 가로지르는 실패 누적 파일. 줄에는 참조(질문 id, 방식, 판정, 원인, 읽은 쪽)만 적고 글은 넣지 않는다.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ARM_LABELS } from "./arms.mjs";
import { causeOf, pathOf } from "./metrics.mjs";
import { pairKey, readJsonl } from "./runfiles.mjs";

const ARMS = Object.keys(ARM_LABELS);
const RIGHT = new Set(["correct", "absent_correct"]);
const ALWAYS = new Set(["incomplete", "wrong", "declined", "failed", "fabricated"]);

const key = (qid, arm) => `${qid}|${arm}`;
const ledgerRows = (file) => readJsonl(file).filter((r) => typeof r.qid === "string" && typeof r.arm === "string");

// (qid, arm)마다 파일의 마지막 판정. 줄의 model이 넘긴 model과 같은 것만 본다. 파일이 없으면 빈 Map.
export function readLedgerState(file, model) {
  return new Map(ledgerRows(file).filter((r) => r.model === model).map((r) => [key(r.qid, r.arm), r.verdict]));
}

// 이 runId가 이미 적은 (qid, arm).
export function writtenPairs(file, runId) {
  return new Set(ledgerRows(file).filter((r) => r.runId === runId).map((r) => key(r.qid, r.arm)));
}

function readsOf(record) {
  const seen = new Set();
  const reads = [];
  for (const call of record.calls ?? []) {
    if (!call.read) continue;
    const { kind, slug, version } = call.read;
    const id = `${kind}|${slug}|${version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    reads.push({ kind, slug, version });
  }
  return reads;
}

// records, verdicts: pairKey(qid, arm)로 찾는 쌍마다의 마지막 줄. previous: readLedgerState가 덧붙이기 전에 읽은 Map.
export function ledgerLines({ runId, at, model, questions, records, verdicts, ctx, previous }) {
  const lines = [];
  for (const question of questions) {
    if (question.holdout) continue;
    for (const arm of ARMS) {
      const record = records.get(pairKey(question.id, arm));
      const verdict = verdicts.get(pairKey(question.id, arm))?.verdict;
      if (!record || !verdict) continue;
      const recovered = RIGHT.has(verdict) && previous.has(key(question.id, arm)) && !RIGHT.has(previous.get(key(question.id, arm)));
      if (!ALWAYS.has(verdict) && !recovered) continue;
      lines.push({
        runId, at, model, qid: question.id, arm, verdict,
        cause: causeOf(record, question, verdict, ctx) ?? null,
        path: arm === "wiki-first" ? pathOf(record) : null,
        ...(recovered ? { recovered: true } : {}),
        read: readsOf(record),
      });
    }
  }
  return lines;
}

// 줄마다 appendFileSync 한 번. 줄이 없으면 폴더도 파일도 만들지 않는다.
export function appendLedger(file, lines) {
  if (lines.length === 0) return;
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
  for (const line of lines) appendFileSync(file, `${JSON.stringify(line)}\n`);
}
