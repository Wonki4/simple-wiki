// 실행 폴더의 파일을 읽고 쓴다: meta.json, answers.jsonl, verdicts.jsonl, report.md, summary.json.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

// 운영자가 고쳐야 시작할 수 있는 문제. 스택 없이 한 줄로 알린다.
export class SetupError extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupError";
  }
}

// 실행 결과는 runRoot 아래에만 쓴다. dir이 그 아래(runRoot 자신은 아님)가 아니면 SetupError.
export function requireUnderRunRoot(runRoot, dir) {
  const rel = relative(resolve(runRoot), resolve(dir));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new SetupError(`실행 폴더는 ${runRoot} 아래에 있어야 합니다: ${dir}`);
  }
}

export const FILES = { meta: "meta.json", answers: "answers.jsonl", verdicts: "verdicts.jsonl", report: "report.md", summary: "summary.json" };
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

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

export const appendLine = (file, value) => appendFileSync(file, `${JSON.stringify(value)}\n`);

// 쓰다 만 마지막 줄 뒤에 다음 줄이 붙지 않게, 줄바꿈 없이 끝난 파일에 줄바꿈을 채운다.
export function closeCutLine(file) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  if (text !== "" && !text.endsWith("\n")) appendFileSync(file, "\n");
}

export const pairKey = (qid, arm) => `${qid}\n${arm}`;

// 같은 (qid, arm)이 여러 줄이면 마지막 줄이 유효하다.
export function latestByPair(rows) {
  const map = new Map();
  for (const row of rows) map.set(pairKey(row.qid, row.arm), row);
  return map;
}

// meta.json이 없으면 null.
export function readMeta(runDir) {
  const file = join(runDir, FILES.meta);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8"));
}

export const writeMeta = (runDir, meta) => writeFileSync(join(runDir, FILES.meta), `${JSON.stringify(meta, null, 2)}\n`);

export function writeReport(runDir, report, summary) {
  writeFileSync(join(runDir, FILES.report), report);
  writeFileSync(join(runDir, FILES.summary), `${JSON.stringify(summary, null, 2)}\n`);
}

const two = (n) => String(n).padStart(2, "0");
// 실행 폴더 이름의 시각 부분: 현지 시각 YYYYMMDD-HHmmss
export const runDirStamp = (d) =>
  `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

// <runRoot>/<YYYYMMDD-HHmmss>를 만든다(현지 시각). 이미 있으면 -2, -3, …을 붙인다. 폴더 이름(runId)을 돌려준다.
export function makeRunDir(runRoot, date) {
  mkdirSync(runRoot, { recursive: true });
  const base = runDirStamp(date);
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

// meta.json에는 Map과 Set을 배열로, 원문은 본문 없이 적는다.
export function ctxToJson(ctx) {
  return {
    space: ctx.space,
    wikiSources: [...ctx.wikiSources],
    wikiPageSlugs: [...ctx.wikiPageSlugs],
    roleSlugs: [...ctx.roleSlugs],
    changedSources: [...ctx.changedSources],
    sourceDocs: [...ctx.sourceDocs].map(([slug, doc]) => ({ slug, title: doc?.title ?? null, version: doc?.version ?? null })),
  };
}

export function ctxFromJson(json) {
  return {
    space: json.space,
    wikiSources: new Map(json.wikiSources),
    wikiPageSlugs: new Set(json.wikiPageSlugs),
    roleSlugs: new Set(json.roleSlugs),
    changedSources: new Set(json.changedSources),
    sourceDocs: new Map(json.sourceDocs.map((d) => [d.slug, d.version == null ? null : { title: d.title, version: d.version }])),
  };
}
