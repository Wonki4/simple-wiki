#!/usr/bin/env node
// 복사본 DB를 직접 세어 위키 실행 결과를 보여 준다.
//   node report.mjs <복사본 DB> [스페이스 키(기본 release-lab)] [호출 로그 경로]
// 로그 경로: 세 번째 인자 > WIKI_MCP_LOG > .run/calls.jsonl (파일 전체를 읽는다)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [DB, SPACE = "release-lab", LOG_ARG] = process.argv.slice(2);
if (!DB) { console.error("사용법: node report.mjs <복사본 DB> [스페이스 키] [호출 로그 경로]"); process.exit(2); }
if (!/^[a-z][a-z0-9_]*$/.test(DB) || !/^[A-Za-z0-9_-]+$/.test(SPACE)) { console.error("DB 이름이나 스페이스 키 형식이 올바르지 않습니다."); process.exit(2); }
const HERE = dirname(fileURLToPath(import.meta.url));
const LOG = LOG_ARG ?? process.env.WIKI_MCP_LOG ?? resolve(HERE, ".run/calls.jsonl");

const sql = (q) =>
  JSON.parse(execFileSync("docker", ["exec", "simple-wiki-postgres-1", "psql", "-U", "wiki", "-d", DB, "-Atqc",
    `SELECT coalesce(json_agg(x), '[]') FROM (${q}) x`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
const one = (q) => Object.values(sql(q)[0] ?? {})[0] ?? 0;

if (!sql(`SELECT 1 AS x FROM "Space" WHERE key = '${SPACE}'`).length) { console.error(`스페이스 '${SPACE}'를 DB ${DB}에서 찾지 못했습니다.`); process.exit(1); }
const S = `(SELECT id FROM "Space" WHERE key = '${SPACE}')`;
const WIKI = `FROM "Page" p WHERE p."spaceId" = ${S} AND p.kind = 'wiki' AND p."deletedAt" IS NULL`;
const DOC = `FROM "Page" d WHERE d."spaceId" = ${S} AND d.kind = 'document' AND d."deletedAt" IS NULL`;

const pages = sql(`
  SELECT p.title, p."wikiRole" AS role, p.version, char_length(p.content) AS chars,
         (SELECT count(*) FROM "WikiPageSource" s WHERE s."wikiPageId" = p.id)::int AS sources
  ${WIKI} ORDER BY p."wikiRole" NULLS LAST, p.title`);
const content = pages.filter((p) => p.role == null);
const stats = (list) => {
  const c = list.map((p) => p.sources).sort((a, b) => a - b);
  const median = c.length ? (c.length % 2 ? c[(c.length - 1) / 2] : (c[c.length / 2 - 1] + c[c.length / 2]) / 2) : 0;
  return { single: list.filter((p) => p.sources === 1).length, text: `최소 ${c[0] ?? 0} / 중앙값 ${median} / 최대 ${c.at(-1) ?? 0}` };
};
const all = stats(pages), only = stats(content);

console.log(`DB ${DB} / 스페이스 ${SPACE}`);
console.log(`\n== 위키 페이지 ==`);
console.log(`위키 페이지 수: ${pages.length} (개요·작성 규칙 제외한 내용 페이지 ${content.length})`);
console.log(`근거가 1개인 페이지: 전체 ${all.single} (get_wiki_status의 singleSourcePages와 같은 기준) / 내용 페이지만 ${only.single}`);
console.log(`페이지당 근거 문서 수, 전체 위키 페이지: ${all.text}`);
console.log(`페이지당 근거 문서 수, 내용 페이지만(역할 없음): ${only.text}`);
console.log(`\n제목 | 역할 | 근거 수 | 본문 글자 수 | 버전`);
for (const p of pages) console.log(`${p.title} | ${p.role ?? "-"} | ${p.sources} | ${p.chars} | v${p.version}`);

const dist = sql(`
  SELECT least(c.n, 3) AS bucket, count(*)::int AS docs FROM (
    SELECT d.id, (SELECT count(DISTINCT s."wikiPageId") FROM "WikiPageSource" s JOIN "Page" w ON w.id = s."wikiPageId"
                  WHERE s."sourcePageId" = d.id AND w."deletedAt" IS NULL) AS n
    ${DOC}) c GROUP BY 1`);
const at = (b) => dist.find((r) => r.bucket === b)?.docs ?? 0;
console.log(`\n== 원문 인용 ==`);
console.log(`원문(살아 있는 문서) 수: ${one(`SELECT count(*)::int ${DOC}`)}`);
console.log(`인용한 위키 페이지 수별 원문: 0개 ${at(0)} / 1개 ${at(1)} / 2개 ${at(2)} / 3개 이상 ${at(3)}`);
console.log(`어떤 위키 페이지에도 인용되지 않은 원문: ${at(0)}`);
console.log(`남은 backlog(반영 기록이 없거나 현재 버전보다 오래된 원문): ${one(`
  SELECT count(*)::int ${DOC.replace(' WHERE', ' LEFT JOIN "WikiSourceReview" r ON r."pageId" = d.id WHERE')} AND (r."pageId" IS NULL OR r.version < d.version)`)}`);

console.log(`\n== 도구 호출 (${LOG}) ==`);
if (!existsSync(LOG)) console.log("기록 없음");
else {
  const by = new Map();
  for (const l of readFileSync(LOG, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(l);
    const k = e.tool ?? "(없음)";
    const t = by.get(k) ?? { calls: 0, errors: 0, ms: 0 };
    t.calls++; if (e.isError) t.errors++; t.ms += e.ms ?? 0;
    by.set(k, t);
  }
  console.log("도구 | 호출 | 오류 | 소요(초)");
  let all = { calls: 0, errors: 0, ms: 0 };
  for (const [k, t] of [...by].sort()) {
    console.log(`${k} | ${t.calls} | ${t.errors} | ${(t.ms / 1000).toFixed(1)}`);
    all.calls += t.calls; all.errors += t.errors; all.ms += t.ms;
  }
  console.log(`합계 | ${all.calls} | ${all.errors} | ${(all.ms / 1000).toFixed(1)}`);
}
