// Summary -> 터미널 점수표와 report.md. 문자열만 만들고 I/O는 하지 않는다.
import { ARM_LABELS } from "./arms.mjs";
import { percentInterval } from "./stats.mjs";

const ARMS = Object.keys(ARM_LABELS);
const GAP = "  ";

export const VERDICT_LABELS = {
  correct: "정답", incomplete: "불완전", wrong: "오답", declined: "답 안 함", absent_correct: "없음 정답",
  fabricated: "지어냄", failed: "실패", infra: "기반 오류", unjudged: "채점 실패",
};
export const CAUSE_LABELS = {
  not_found: "못 찾음", stopped_at_wiki: "위키에서 멈춤", stopped_at_stale_wiki: "뒤처진 위키",
  read_source: "원문을 읽고도 틀림", failed: "실패",
};

const ratio = (r) => (!r || !(r.n > 0) ? "-" : `${r.k}/${r.n}`);

function accuracy(a) {
  if (!a || !(a.n > 0)) return "-";
  const text = `${((a.k / a.n) * 100).toFixed(1)}% ${a.k}/${a.n}`;
  if (a.lo == null || a.hi == null) return text;
  return `${text} (${percentInterval(a.lo, a.hi)})`;
}

// 표시 폭: 동아시아 전각 범위는 2칸, 나머지는 1칸.
const WIDE_RANGES = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]];
const displayWidth = (s) => {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    w += WIDE_RANGES.some(([a, b]) => c >= a && c <= b) ? 2 : 1;
  }
  return w;
};
const pad = (s, width) => s + " ".repeat(Math.max(0, width - displayWidth(s)));

function table(rows) {
  const widths = [];
  for (const row of rows) row.forEach((cell, i) => { widths[i] = Math.max(widths[i] ?? 0, displayWidth(cell)); });
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i]))).join(GAP).trimEnd());
}

const pendingWarning = (n) => `주의: (질문, 방식) ${n}개를 아직 풀지 않았습니다.`;

const armsPresent = (summary) => ARMS.filter((a) => summary.arms[a]);

function removedLines(removed) {
  const missing = removed?.missing ?? [];
  const changed = removed?.changed ?? [];
  const lines = [`뺀 질문: 근거 원문이 없어짐 ${missing.length} · 근거 원문이 바뀜 ${changed.length}`];
  if (missing.length) lines.push(`  없어짐: ${missing.map((m) => `${m.id} (${m.slug})`).join(", ")}`);
  if (changed.length) {
    lines.push(`  바뀜: ${changed.map((c) => `${c.id} (${c.slug}, 적힌 버전 ${c.version} → 현재 ${c.currentVersion})`).join(", ")}`);
  }
  return lines;
}

const COLUMNS = ["방식", "정확도 (95% 구간)", "불완전", "답한 비율", "없음 판별", "첫 선택", "호출/질문", "실패", "기반 오류"];

function scoreRows(summary, arms) {
  const rows = [];
  for (const arm of arms) {
    const e = summary.arms[arm];
    rows.push({
      sub: false,
      cells: [
        ARM_LABELS[arm], accuracy(e.accuracy), String(e.incomplete), ratio(e.answered), ratio(e.absentCorrect),
        ratio(e.firstPick), e.callsPerQuestion == null ? "-" : e.callsPerQuestion.toFixed(1), String(e.failed), String(e.infra),
      ],
    });
    if (e.paths) {
      rows.push({ sub: true, cells: ["위키에서 답함", accuracy(e.paths.wiki?.accuracy)] });
      rows.push({ sub: true, cells: ["원문까지 감", accuracy(e.paths.source?.accuracy)] });
    }
  }
  return rows;
}

function noteLines(summary, arms, focus) {
  const c = summary.counts;
  const notes = [];
  if (focus) {
    const label = ARM_LABELS[focus];
    const h = summary.holdout?.[focus];
    notes.push(c.holdout > 0 && h
      ? `보류 문항만(${label}): 정확도 ${accuracy(h.accuracy)} · 답한 비율 ${ratio(h.answered)} · 없음 판별 ${ratio(h.absentCorrect)}`
      : "보류 문항만: 없음");
  } else {
    notes.push("보류 문항만: 없음");
  }

  const stale = summary.stale;
  if (!stale?.questionIds?.length) {
    notes.push("뒤처진 위키 질문만: 없음");
  } else {
    const parts = arms.map((arm) => {
      const s = stale.arms?.[arm];
      const via = s && s.viaSource !== undefined ? `(원문까지 감 ${s.viaSource})` : "";
      return `${ARM_LABELS[arm]} ${ratio(s)}${via}`;
    });
    notes.push(`뒤처진 위키 질문만: ${parts.join(" · ")}`);
  }

  if (focus) {
    const k = summary.causes?.[focus] ?? {};
    const n = (key) => k[key] ?? 0;
    notes.push(`틀린 답의 원인(${ARM_LABELS[focus]}): ${[
      `${CAUSE_LABELS.not_found} ${n("not_found")}`,
      `${CAUSE_LABELS.stopped_at_wiki} ${n("stopped_at_wiki") + n("stopped_at_stale_wiki")}(${CAUSE_LABELS.stopped_at_stale_wiki} ${n("stopped_at_stale_wiki")})`,
      `${CAUSE_LABELS.read_source} ${n("read_source")}`,
      `${CAUSE_LABELS.failed} ${n("failed")}`,
    ].join(" · ")}`);
  }

  const unjudged = arms.filter((a) => summary.arms[a].unjudged > 0).map((a) => `${ARM_LABELS[a]} ${summary.arms[a].unjudged}`);
  if (unjudged.length) notes.push(`채점 실패: ${unjudged.join(" · ")}`);

  const overflow = summary.contextOverflow;
  if (overflow?.count > 0) {
    const big = overflow.largest ? ` · 가장 컸던 도구 응답: ${overflow.largest.name} ${overflow.largest.chars}자` : "";
    notes.push(`컨텍스트 초과 ${overflow.count}건${big}`);
  }
  return notes;
}

// 터미널 점수표와 웹 화면이 같은 글자를 찍도록, 점수표의 내용을 구조로 먼저 낸다.
export function scoreboardView(summary) {
  const arms = armsPresent(summary);
  const c = summary.counts;
  const focus = arms.includes("wiki-first") ? "wiki-first" : arms[arms.length - 1];
  const rows = scoreRows(summary, arms);
  let list = null;
  if (focus) {
    const focusRow = rows.find((r) => !r.sub && r.cells[0] === ARM_LABELS[focus]);
    const a = summary.arms[focus].accuracy;
    list = {
      arm: focus,
      label: ARM_LABELS[focus],
      accuracy: focusRow.cells[1],
      k: a?.k,
      n: a?.n,
      fabricated: (summary.wrong ?? []).filter((w) => w.arm === focus && w.verdict === "fabricated").length,
    };
  }
  return {
    warning: summary.pending > 0 ? pendingWarning(summary.pending) : null,
    title: `스페이스 ${summary.space} · 모델 ${summary.model} · 채점 ${summary.judgeModel}`,
    counts: `질문 ${c.total}개(답 있음 ${c.answer}, 답 없음 ${c.absent}) · 그중 보류 문항 ${c.holdout}개`,
    removed: removedLines(summary.removed),
    columns: COLUMNS,
    rows,
    notes: noteLines(summary, arms, focus),
    list,
  };
}

export function renderScoreboard(summary) {
  const v = scoreboardView(summary);
  const lines = [];
  if (v.warning) lines.push(v.warning, "");
  lines.push(
    v.title,
    v.counts,
    ...v.removed,
    "",
    ...table([v.columns, ...v.rows.map((r) => (r.sub ? [`  ${r.cells[0]}`, ...r.cells.slice(1)] : r.cells))]),
    "",
    ...v.notes,
  );
  return `${lines.join("\n")}\n`;
}

const cell = (text) => String(text ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

export function renderReport(summary, wrongAnswers) {
  const lines = [];
  if (summary.pending > 0) lines.push(pendingWarning(summary.pending), "");
  const board = renderScoreboard({ ...summary, pending: 0 }).trimEnd();
  lines.push("# 위키 답변 측정", "", "```", board, "```", "", "## 틀린 답", "");
  if (!wrongAnswers.length) {
    lines.push("없음");
  } else {
    lines.push("| 질문 | 방식 | 판정 | 원인 | 답 |", "| --- | --- | --- | --- | --- |");
    for (const w of wrongAnswers) {
      const answer = w.answer ? cell(w.answer) : "-";
      lines.push(`| ${cell(w.qid)} | ${ARM_LABELS[w.arm] ?? w.arm} | ${VERDICT_LABELS[w.verdict] ?? w.verdict} | ${CAUSE_LABELS[w.cause] ?? "-"} | ${answer} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}
