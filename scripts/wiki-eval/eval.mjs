#!/usr/bin/env node
// 위키 답변 측정 명령. 인자를 읽어 설정·MCP·LLM 객체를 만들고 lib/run.mjs에 넘긴다.
// 종료 코드: 정상 0, 사용법·설정 오류 2, 실행 오류 1.
import { parseArgs } from "node:util";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig, loadPublishConfig, loadServeConfig } from "./lib/config.mjs";
import { createLlm } from "./lib/llm.mjs";
import { connectMcp, withRetry } from "./lib/mcp.mjs";
import { QuestionFileError } from "./lib/questions.mjs";
import { ARM_LABELS } from "./lib/arms.mjs";
import { VERDICT_LABELS, renderScoreboard } from "./lib/report.mjs";
import { createPublisher, runStatus } from "./lib/publish.mjs";
import { parseUntil, rebuildReport, runEval } from "./lib/run.mjs";
import { SetupError, readMeta, requireUnderRunRoot } from "./lib/runfiles.mjs";
import { checkSetup } from "./lib/check.mjs";
import { createEvalApi, createJobRunner, serveLoop } from "./lib/serve.mjs";
import { auditAgreement, auditEntries, auditItemsFromRun, pickAuditSample } from "./lib/audit.mjs";
import { percentInterval, wilson } from "./lib/stats.mjs";

const BEAT_MS = 60_000;
const RUN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".run");

const USAGE = [
  "사용법:",
  "  node scripts/wiki-eval/eval.mjs check <질문 파일>",
  "  node scripts/wiki-eval/eval.mjs run <질문 파일> [--arms source,wiki,wiki-first] [--limit N] [--resume <실행 폴더>]",
  "                                      [--until HH:MM] [--concurrency N] [--max-calls N] [--publish]",
  "  node scripts/wiki-eval/eval.mjs publish <실행 폴더>",
  "  node scripts/wiki-eval/eval.mjs report <실행 폴더>",
  "  node scripts/wiki-eval/eval.mjs audit <실행 폴더> [--n 50] [--seed 1]",
  "  node scripts/wiki-eval/eval.mjs audit-score <검수 파일>",
  "  node scripts/wiki-eval/eval.mjs serve",
].join("\n");

const RUN_OPTIONS = {
  arms: { type: "string" }, limit: { type: "string" }, resume: { type: "string" }, until: { type: "string" },
  concurrency: { type: "string" }, "max-calls": { type: "string" }, publish: { type: "boolean" },
};
const AUDIT_OPTIONS = { n: { type: "string" }, seed: { type: "string" } };
const TARGET_NAMES = { check: "질문 파일", run: "질문 파일", report: "실행 폴더", publish: "실행 폴더", audit: "실행 폴더", "audit-score": "검수 파일" };

class UsageError extends Error {}

function positiveInt(name, value) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`${name} 값은 1 이상의 정수여야 합니다: ${value}`);
  return Number(value);
}

function parseCommand(argv) {
  const [command, ...rest] = argv;
  if (command === "serve") {
    if (rest.length) throw new UsageError("serve 명령은 인자를 받지 않습니다.");
    return { command };
  }
  if (!Object.hasOwn(TARGET_NAMES, command)) {
    throw new UsageError(command ? `알 수 없는 명령입니다: ${command}` : "명령이 필요합니다.");
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: command === "run" ? RUN_OPTIONS : command === "audit" ? AUDIT_OPTIONS : {}, allowPositionals: true, strict: true });
  } catch (e) {
    const option = /'(--?[^' ]+)/.exec(e.message)?.[1] ?? "";
    if (e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw new UsageError(`알 수 없는 옵션입니다: ${option}`);
    throw new UsageError(`옵션 값이 없거나 올바르지 않습니다: ${option}`);
  }
  if (parsed.positionals.length !== 1) {
    throw new UsageError(`${command} 명령에는 ${TARGET_NAMES[command]} 하나가 필요합니다.`);
  }
  const v = parsed.values;
  let arms;
  if (v.arms !== undefined) {
    arms = v.arms.split(",").map((a) => a.trim()).filter(Boolean);
    const unknown = arms.filter((a) => !ARM_LABELS[a]);
    if (arms.length === 0 || unknown.length) throw new UsageError(`알 수 없는 방식입니다: ${unknown.join(",") || v.arms}`);
  }
  let until = null;
  if (v.until !== undefined) {
    try {
      until = parseUntil(v.until, new Date());
    } catch (e) {
      throw new UsageError(e.message);
    }
  }
  return {
    command, target: parsed.positionals[0], arms, until, resume: v.resume, publish: v.publish === true,
    limit: positiveInt("--limit", v.limit),
    concurrency: positiveInt("--concurrency", v.concurrency),
    maxCalls: positiveInt("--max-calls", v["max-calls"]),
    auditN: positiveInt("--n", v.n), auditSeed: positiveInt("--seed", v.seed),
  };
}

const percent = (k, n) => `${((k / n) * 100).toFixed(1)}%`;

function auditCommand(runDir, n = 50, seed = 1, out) {
  requireUnderRunRoot(RUN_ROOT, runDir);
  const file = join(runDir, "audit.json");
  const { items, questionsById } = auditItemsFromRun(runDir);
  if (existsSync(file)) {
    console.error(`이미 있습니다: ${file}. 다시 만들려면 파일을 지우세요.`);
    return 2;
  }
  const entries = auditEntries(pickAuditSample(items, n, seed), questionsById);
  if (entries.length === 0) {
    console.error("채점된 항목이 없습니다.");
    return 1;
  }
  writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`);
  out(`검수 파일: ${file} (${entries.length}개)`);
  out("각 항목의 human 칸에 correct, incomplete, wrong 중 하나를 적은 뒤 audit-score로 일치율을 보세요.");
  return 0;
}

function auditScoreCommand(file, out) {
  let entries;
  try {
    entries = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new SetupError(e.code === "ENOENT" ? `검수 파일이 없습니다: ${file}` : `검수 파일을 읽을 수 없습니다: ${file}`);
  }
  if (!Array.isArray(entries)) throw new SetupError(`검수 파일이 JSON 배열이 아닙니다: ${file}`);
  let r;
  try {
    r = auditAgreement(entries);
  } catch (e) {
    throw new SetupError(e.message);
  }
  if (r.filled === 0) {
    console.error("채운 항목이 없습니다. human 칸에 correct, incomplete, wrong 중 하나를 적으세요.");
    return 1;
  }
  const w = wilson(r.agree, r.filled);
  out(`일치 ${r.agree}/${r.filled} (${percent(r.agree, r.filled)}, 95% 구간 ${percentInterval(w.lo, w.hi)}) · 안 채운 항목 ${r.skipped}`);
  const label = (v) => VERDICT_LABELS[v] ?? v;
  for (const d of r.disagreements) {
    out(`  #${d.n} ${d.qid} · ${ARM_LABELS[d.arm] ?? d.arm}: 채점기 ${label(d.judge)} / 사람 ${label(d.human)}`);
  }
  return 0;
}

// 위키가 정한 시간에 할 일을 묻고 돌린다. SIGTERM·SIGINT를 받으면 풀던 쌍을 마무리하고 끝낸다(두 번째 신호는 곧바로).
async function serveCommand(out) {
  const config = loadServeConfig(process.env);
  let stopping = false;
  const wakers = new Set(); // 쉬고 있는 sleep을 멈춤 신호에 곧바로 깨운다
  const onSignal = () => {
    if (stopping) process.exit(1);
    stopping = true;
    out("멈춤 신호를 받았습니다. 풀던 쌍을 마무리하고 끝냅니다. 한 번 더 보내면 곧바로 끝납니다.");
    for (const wake of wakers) wake();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  const sleep = (ms) => new Promise((resolve) => {
    if (stopping) return resolve();
    const wake = () => {
      clearTimeout(timer);
      wakers.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    wakers.add(wake);
  });
  const shouldStop = () => stopping;
  const api = createEvalApi({ wikiUrl: config.wikiUrl, token: config.mcpToken });
  const runJob = createJobRunner({
    runRoot: RUN_ROOT, wikiUrl: config.wikiUrl, token: config.mcpToken, api, out, shouldStop, sleep,
    connect: async () => withRetry(await connectMcp({ url: config.mcpUrl, token: config.mcpToken })),
    llmFor: (model) => createLlm({ baseUrl: config.llmBaseUrl, model, key: config.llmKey }),
  });
  out("위키에 할 일을 묻기 시작합니다.");
  await serveLoop({ api, runJob, out, sleep, shouldStop });
  out("멈췄습니다.");
  return 0;
}

async function main(argv) {
  let cmd;
  try {
    cmd = parseCommand(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(e.message);
    console.error(USAGE);
    return 2;
  }
  const out = (line) => console.log(line);

  if (cmd.command === "serve") return serveCommand(out);

  if (cmd.command === "audit") return auditCommand(cmd.target, cmd.auditN, cmd.auditSeed, out);
  if (cmd.command === "audit-score") return auditScoreCommand(cmd.target, out);

  if (cmd.command === "report") {
    requireUnderRunRoot(RUN_ROOT, cmd.target);
    process.stdout.write(renderScoreboard(rebuildReport(cmd.target)));
    return 0;
  }

  if (cmd.command === "publish") {
    requireUnderRunRoot(RUN_ROOT, cmd.target);
    const { wikiUrl, mcpToken } = loadPublishConfig(process.env);
    const summary = rebuildReport(cmd.target);
    const meta = readMeta(cmd.target);
    const total = meta.questions.length * meta.arms.length;
    const publisher = createPublisher({ wikiUrl, token: mcpToken, out });
    await publisher.start({ runDir: cmd.target, meta, total, done: total - summary.pending });
    const ok = await publisher.finish({ runDir: cmd.target, summary, status: runStatus({ summary, stopped: false }) });
    return ok ? 0 : 1;
  }

  const config = loadConfig(process.env, { publish: cmd.publish });
  const llmFor = (model, extra = {}) => createLlm({ baseUrl: config.llmBaseUrl, model, key: config.llmKey, ...extra });
  const connect = async () => withRetry(await connectMcp({ url: config.mcpUrl, token: config.mcpToken }));

  if (cmd.command === "check") {
    let mcp = null;
    let mcpError = null;
    try {
      mcp = await connect();
    } catch (e) {
      mcpError = e;
    }
    try {
      const ok = await checkSetup({
        questionFile: cmd.target, mcp, mcpError, out,
        llm: llmFor(config.llmModel, { maxAttempts: 1 }), judgeLlm: llmFor(config.judgeModel, { maxAttempts: 1 }),
      });
      return ok ? 0 : 1;
    } finally {
      await mcp?.close();
    }
  }

  const mcp = await connect();
  const publisher = cmd.publish ? createPublisher({ wikiUrl: config.wikiUrl, token: config.mcpToken, out }) : null;
  // 한 쌍이 오래 걸려도 이력에서 중단됨으로 보이지 않게 60초마다 소식을 다시 보낸다.
  const heartbeat = publisher ? setInterval(() => publisher.beat(), BEAT_MS) : null;
  heartbeat?.unref();
  try {
    const result = await runEval({
      questionFile: cmd.target, arms: cmd.arms, limit: cmd.limit, resumeDir: cmd.resume, until: cmd.until,
      concurrency: cmd.concurrency, maxToolCalls: cmd.maxCalls, runRoot: RUN_ROOT,
      mcp, llm: llmFor(config.llmModel), judgeLlm: llmFor(config.judgeModel), out,
      ...(publisher && { onStart: (s) => publisher.start(s), onProgress: (p) => publisher.progress(p) }),
    }).catch(async (e) => {
      await publisher?.fail(e?.message ?? String(e));
      throw e;
    });
    if (!publisher) return 0;
    const status = runStatus({ summary: result.summary, stopped: result.stopped });
    return (await publisher.finish({ runDir: result.runDir, summary: result.summary, status })) ? 0 : 1;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    await mcp.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    const setup = e instanceof ConfigError || e instanceof QuestionFileError || e instanceof SetupError;
    console.error(setup ? e.message : `오류: ${e?.message ?? e}`);
    process.exitCode = setup ? 2 : 1;
  },
);
