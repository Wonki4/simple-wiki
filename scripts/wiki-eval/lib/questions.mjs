// 질문 파일 검증과, 실행 시작 때 근거 원문 상태에 따라 질문을 가려내는 순수 로직.

export class QuestionFileError extends Error {
  constructor(errors) {
    super(`질문 파일이 올바르지 않습니다 (${errors.length}건):\n- ${errors.join("\n- ")}`);
    this.name = "QuestionFileError";
    this.errors = errors;
  }
}

export const nfc = (s) => s.normalize("NFC");

const TOP_KEYS = new Set(["space", "questions"]);
const QUESTION_KEYS = new Set(["id", "question", "expect", "points", "sources", "holdout"]);
const SOURCE_KEYS = new Set(["slug", "version"]);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";

function checkSources(label, sources, errors) {
  if (!Array.isArray(sources) || sources.length === 0) {
    errors.push(`${label}: sources 값은 항목이 1개 이상 든 배열이어야 합니다`);
    return;
  }
  sources.forEach((s, i) => {
    const at = `sources[${i}]`;
    if (!isObject(s)) return errors.push(`${label}: ${at} 값은 객체여야 합니다`);
    for (const k of Object.keys(s))
      if (!SOURCE_KEYS.has(k)) errors.push(`${label}: 알 수 없는 키입니다: ${at}.${k}`);
    if (!isText(s.slug)) errors.push(`${label}: ${at}.slug 값은 비어 있지 않은 글이어야 합니다`);
    if (!Number.isInteger(s.version) || s.version < 1)
      errors.push(`${label}: ${at}.version 값은 1 이상의 정수여야 합니다`);
  });
}

function checkQuestion(q, index, seen, errors) {
  const label = isObject(q) && isText(q.id) ? q.id : `#${index + 1}`;
  if (!isObject(q)) return errors.push(`${label}: 질문은 객체여야 합니다`);
  for (const k of Object.keys(q))
    if (!QUESTION_KEYS.has(k)) errors.push(`${label}: 알 수 없는 키입니다: ${k}`);
  if (!isText(q.id)) errors.push(`${label}: id 값은 비어 있지 않은 글이어야 합니다`);
  else if (seen.has(q.id)) errors.push(`${label}: 중복된 id입니다 (${q.id})`);
  else seen.add(q.id);
  if (!isText(q.question)) errors.push(`${label}: question 값은 비어 있지 않은 글이어야 합니다`);
  if (q.holdout !== undefined && typeof q.holdout !== "boolean")
    errors.push(`${label}: holdout 값은 true 또는 false여야 합니다`);

  if (q.expect === "answer") {
    if (!Array.isArray(q.points) || q.points.length === 0 || !q.points.every(isText))
      errors.push(`${label}: points 값은 비어 있지 않은 글이 1개 이상 든 배열이어야 합니다`);
    checkSources(label, q.sources, errors);
  } else if (q.expect === "absent") {
    if (q.points !== undefined) errors.push(`${label}: absent 질문에는 points를 쓰지 않습니다`);
    if (q.sources !== undefined) errors.push(`${label}: absent 질문에는 sources를 쓰지 않습니다`);
  } else {
    errors.push(`${label}: expect 값은 "answer" 또는 "absent"여야 합니다`);
  }
}

export function parseQuestionFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new QuestionFileError([`파일이 JSON이 아닙니다 (${e.message})`]);
  }
  if (!isObject(data)) throw new QuestionFileError(["파일 최상위는 객체여야 합니다"]);

  const errors = [];
  for (const k of Object.keys(data))
    if (!TOP_KEYS.has(k)) errors.push(`알 수 없는 키입니다: ${k}`);
  if (!isText(data.space)) errors.push("space 값은 비어 있지 않은 글이어야 합니다");
  if (!Array.isArray(data.questions) || data.questions.length === 0)
    errors.push("questions 값은 질문이 1개 이상 든 배열이어야 합니다");
  else {
    const seen = new Set();
    data.questions.forEach((q, i) => checkQuestion(q, i, seen, errors));
  }
  if (errors.length) throw new QuestionFileError(errors);
  return { space: data.space, questions: data.questions };
}

// current: 근거 원문 slug -> 현재 버전(없으면 null). 키는 NFC로 맞춰 비교한다.
export function partitionBySources(questions, current) {
  const now = new Map();
  for (const [slug, version] of current) now.set(nfc(slug), version);

  const runnable = [];
  const removed = { missing: [], changed: [] };
  for (const q of questions) {
    const sources = q.sources ?? [];
    const gone = sources.find((s) => now.get(nfc(s.slug)) == null);
    if (gone) {
      removed.missing.push({ id: q.id, slug: gone.slug });
      continue;
    }
    const stale = sources.find((s) => now.get(nfc(s.slug)) !== s.version);
    if (stale) {
      removed.changed.push({
        id: q.id, slug: stale.slug, version: stale.version, currentVersion: now.get(nfc(stale.slug)),
      });
      continue;
    }
    runnable.push(q);
  }
  return { runnable, removed };
}
