// 답변 기록 + 판정 -> 첫 선택, 경로, 틀린 원인, 뒤처진 위키 질문, 그리고 summary.json 하나. I/O 없음.
import { rates } from "./verdict.mjs";
import { wilson } from "./stats.mjs";
import { ARM_LABELS } from "./arms.mjs";
import { nfc } from "./questions.mjs";

const ARMS = Object.keys(ARM_LABELS);
const CAUSE_VERDICTS = new Set(["incomplete", "wrong", "declined", "failed"]);
const WRONG_VERDICTS = new Set(["incomplete", "wrong", "declined", "failed", "fabricated"]);
const CAUSES = ["not_found", "stopped_at_wiki", "stopped_at_stale_wiki", "read_source", "failed"];

const questionSources = (q) => (q.sources ?? []).map((s) => nfc(s.slug));

// 위키 페이지를 읽은 호출이 인용한 원문들. read.sources가 없으면 ctx.wikiSources에서 찾는다.
function citedSources(read, ctx) {
  if (read.sources) return read.sources;
  const slug = nfc(read.slug);
  for (const [key, value] of ctx.wikiSources) if (nfc(key) === slug) return value;
  return [];
}

const wikiReads = (record) => record.calls.map((c) => c.read).filter((r) => r?.kind === "wiki");

export function firstPickHit(record, question, ctx) {
  const roles = new Set([...ctx.roleSlugs].map(nfc));
  const first = wikiReads(record).find((r) => !roles.has(nfc(r.slug)));
  if (!first) return false;
  const wanted = new Set(questionSources(question));
  return citedSources(first, ctx).some((s) => wanted.has(nfc(s.slug)));
}

export function pathOf(record) {
  return record.calls.some((c) => c.read?.kind === "document") ? "source" : "wiki";
}

export function causeOf(record, question, verdict, ctx) {
  if (question.expect !== "answer" || !CAUSE_VERDICTS.has(verdict)) return null;
  if (verdict === "failed" || record.status === "failed") return "failed";
  const wanted = new Set(questionSources(question));
  if (record.calls.some((c) => c.read?.kind === "document" && wanted.has(nfc(c.read.slug)))) return "read_source";
  let stopped = false;
  for (const read of wikiReads(record)) {
    const hits = citedSources(read, ctx).filter((s) => wanted.has(nfc(s.slug)));
    if (hits.length === 0) continue;
    if (hits.some((s) => s.changed)) return "stopped_at_stale_wiki";
    stopped = true;
  }
  return stopped ? "stopped_at_wiki" : "not_found";
}

export function isStaleQuestion(question, ctx) {
  const changed = new Set([...ctx.changedSources].map(nfc));
  return questionSources(question).some((s) => changed.has(s));
}

const withInterval = ({ k, n }) => ({ k, n, lo: wilson(k, n)?.lo ?? null, hi: wilson(k, n)?.hi ?? null });
const shortRates = (items) => {
  const r = rates(items);
  return { accuracy: withInterval(r.accuracy), answered: r.answered, absentCorrect: r.absentCorrect };
};

export function summarize({ meta, questions, records, verdicts, ctx, removed }) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const verdictOfPair = new Map(verdicts.map((v) => [`${v.qid}\n${v.arm}`, v.verdict]));
  const rows = records
    .filter((r) => byId.has(r.qid))
    .map((record) => ({ record, question: byId.get(record.qid), verdict: verdictOfPair.get(`${record.qid}\n${record.arm}`) ?? "unjudged" }));
  const order = new Map(questions.map((q, i) => [q.id, i]));
  const armsRun = ARMS.filter((a) => rows.some((r) => r.record.arm === a));
  const staleIds = questions.filter((q) => q.expect === "answer" && isStaleQuestion(q, ctx)).map((q) => q.id);
  const isStale = new Set(staleIds);
  const overflow = rows.filter((r) => r.record.failure === "context");

  const arms = {}; const holdout = {}; const causes = {}; const stale = {};
  for (const arm of armsRun) {
    const mine = rows.filter((r) => r.record.arm === arm);
    const items = mine.map(({ question, verdict }) => ({ question, verdict }));
    const live = mine.filter((r) => r.verdict !== "infra");
    const base = rates(items);
    const entry = {
      ...base, accuracy: withInterval(base.accuracy),
      firstPick: null,
      callsPerQuestion: live.length ? Math.round((live.reduce((a, r) => a + r.record.calls.length, 0) / live.length) * 10) / 10 : null,
    };
    if (arm !== "source") {
      const answers = live.filter((r) => r.question.expect === "answer");
      entry.firstPick = { k: answers.filter((r) => firstPickHit(r.record, r.question, ctx)).length, n: answers.length };
    }
    if (arm === "wiki-first") {
      entry.paths = {};
      for (const path of ["wiki", "source"]) {
        const sub = items.filter((_, i) => pathOf(mine[i].record) === path);
        entry.paths[path] = { accuracy: withInterval(rates(sub).accuracy) };
      }
    }
    arms[arm] = entry;
    const held = items.filter((i) => i.question.holdout === true);
    holdout[arm] = shortRates(held);

    causes[arm] = Object.fromEntries(CAUSES.map((c) => [c, 0]));
    for (const r of mine) {
      const cause = causeOf(r.record, r.question, r.verdict, ctx);
      if (cause) causes[arm][cause] += 1;
    }

    const staleRows = live.filter((r) => isStale.has(r.question.id));
    stale[arm] = { k: staleRows.filter((r) => r.verdict === "correct").length, n: staleRows.length };
    if (arm === "wiki-first") stale[arm].viaSource = staleRows.filter((r) => pathOf(r.record) === "source").length;
  }

  const wrong = rows
    .filter((r) => WRONG_VERDICTS.has(r.verdict))
    .sort((a, b) => order.get(a.question.id) - order.get(b.question.id) || ARMS.indexOf(a.record.arm) - ARMS.indexOf(b.record.arm))
    .map((r) => ({ qid: r.question.id, arm: r.record.arm, verdict: r.verdict, cause: causeOf(r.record, r.question, r.verdict, ctx), holdout: r.question.holdout === true }));

  let largest = null;
  for (const r of overflow) {
    const c = r.record.largestCall;
    if (c && (!largest || c.chars > largest.chars)) largest = { name: c.name, chars: c.chars };
  }

  return {
    space: meta.space, model: meta.model, judgeModel: meta.judgeModel, runId: meta.runId,
    counts: {
      total: questions.length,
      answer: questions.filter((q) => q.expect === "answer").length,
      absent: questions.filter((q) => q.expect === "absent").length,
      holdout: questions.filter((q) => q.holdout === true).length,
    },
    removed,
    arms, holdout,
    stale: { questionIds: staleIds, arms: stale },
    causes, wrong,
    contextOverflow: { count: overflow.length, largest },
  };
}
