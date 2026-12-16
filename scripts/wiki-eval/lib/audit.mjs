// 사람 검수: 채점기가 매긴 답변에서 표본을 뽑아 사람이 판정을 적게 하고, 채점기와 얼마나 일치하는지 센다.
import { join } from "node:path";
import { FILES, latestByPair, pairKey, readJsonl, readMeta } from "./runfiles.mjs";
import { SetupError } from "./run.mjs";

export const AUDIT_VERDICTS = ["correct", "incomplete", "wrong"];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// items 가운데 채점된 것(correct, incomplete, wrong)만 씨앗으로 섞어 n개를 낸다. items는 바꾸지 않는다.
export function pickAuditSample(items, n = 50, seed = 1) {
  const pool = items.filter((i) => AUDIT_VERDICTS.includes(i.verdict));
  const random = mulberry32(seed);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

// 실행 폴더에서 (질문, 방식)마다 마지막 기록과 마지막 채점을 모아 항목을 만든다. meta.questions에 있는 질문만 쓴다.
export function auditItemsFromRun(runDir) {
  const meta = readMeta(runDir);
  if (!meta) throw new SetupError(`실행 폴더에 meta.json이 없습니다: ${runDir}`);
  const records = latestByPair(readJsonl(join(runDir, FILES.answers)));
  const verdicts = latestByPair(readJsonl(join(runDir, FILES.verdicts)));
  const questionsById = new Map(meta.questions.map((q) => [q.id, q]));
  const items = [];
  for (const q of meta.questions) {
    for (const arm of meta.arms) {
      const verdict = verdicts.get(pairKey(q.id, arm));
      if (!verdict) continue;
      items.push({ qid: q.id, arm, verdict: verdict.verdict, note: verdict.note, answer: records.get(pairKey(q.id, arm))?.answer });
    }
  }
  return { items, questionsById };
}

export function auditEntries(sample, questionsById) {
  const find = (qid) => (questionsById instanceof Map ? questionsById.get(qid) : questionsById?.[qid]);
  return sample.map((item, i) => {
    const q = find(item.qid);
    return {
      n: i + 1, qid: item.qid, arm: item.arm, question: q?.question ?? "", points: q?.points ?? [],
      answer: item.answer ?? "", judge: item.verdict, judgeNote: item.note ?? "", human: "",
    };
  });
}

export function auditAgreement(entries) {
  let filled = 0;
  let agree = 0;
  const disagreements = [];
  for (const e of entries) {
    const human = typeof e.human === "string" ? e.human.trim() : e.human;
    if (human === "" || human === undefined || human === null) continue;
    if (!AUDIT_VERDICTS.includes(human)) {
      throw new Error(`#${e.n}의 human 값이 올바르지 않습니다: ${JSON.stringify(e.human)}. ${AUDIT_VERDICTS.join(", ")} 중 하나여야 합니다.`);
    }
    filled++;
    if (human === e.judge) agree++;
    else disagreements.push({ n: e.n, qid: e.qid, arm: e.arm, judge: e.judge, human });
  }
  return { filled, agree, skipped: entries.length - filled, disagreements };
}
