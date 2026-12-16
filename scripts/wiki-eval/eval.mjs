#!/usr/bin/env node
// 위키 답변 측정 명령. 인자를 읽어 설정·MCP·LLM 객체를 만들고 lib/run.mjs에 넘긴다.
// 종료 코드: 정상 0, 사용법·설정 오류 2, 실행 오류 1.
import { parseArgs } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig } from "./lib/config.mjs";
import { createLlm } from "./lib/llm.mjs";
import { connectMcp, withRetry } from "./lib/mcp.mjs";
import { QuestionFileError } from "./lib/questions.mjs";
import { ARM_LABELS } from "./lib/arms.mjs";
import { renderScoreboard } from "./lib/report.mjs";
import { SetupError, parseUntil, rebuildReport, runEval } from "./lib/run.mjs";
import { checkSetup } from "./lib/check.mjs";

const RUN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".run");

const USAGE = [
  "사용법:",
  "  node scripts/wiki-eval/eval.mjs check <질문 파일>",
  "  node scripts/wiki-eval/eval.mjs run <질문 파일> [--arms source,wiki,wiki-first] [--limit N] [--resume <실행 폴더>]",
  "                                      [--until HH:MM] [--concurrency N] [--max-calls N]",
  "  node scripts/wiki-eval/eval.mjs report <실행 폴더>",
].join("\n");

const RUN_OPTIONS = {
  arms: { type: "string" }, limit: { type: "string" }, resume: { type: "string" }, until: { type: "string" },
  concurrency: { type: "string" }, "max-calls": { type: "string" },
};

class UsageError extends Error {}

function positiveInt(name, value) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new UsageError(`${name}는 1 이상의 정수여야 합니다: ${value}`);
  return Number(value);
}

function parseCommand(argv) {
  const [command, ...rest] = argv;
  if (!["check", "run", "report"].includes(command)) {
    throw new UsageError(command ? `알 수 없는 명령입니다: ${command}` : "명령이 필요합니다.");
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: command === "run" ? RUN_OPTIONS : {}, allowPositionals: true, strict: true });
  } catch (e) {
    const option = /'(--?[^' ]+)/.exec(e.message)?.[1] ?? "";
    if (e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw new UsageError(`알 수 없는 옵션입니다: ${option}`);
    throw new UsageError(`옵션 값이 없거나 올바르지 않습니다: ${option}`);
  }
  if (parsed.positionals.length !== 1) {
    throw new UsageError(`${command} 명령에는 ${command === "report" ? "실행 폴더" : "질문 파일"} 하나가 필요합니다.`);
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
    command, target: parsed.positionals[0], arms, until, resume: v.resume,
    limit: positiveInt("--limit", v.limit),
    concurrency: positiveInt("--concurrency", v.concurrency),
    maxCalls: positiveInt("--max-calls", v["max-calls"]),
  };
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

  if (cmd.command === "report") {
    process.stdout.write(renderScoreboard(rebuildReport(cmd.target)));
    return 0;
  }

  const config = loadConfig(process.env);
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
      const ok = await checkSetup({ questionFile: cmd.target, mcp, mcpError, llm: llmFor(config.llmModel, { maxAttempts: 1 }), out });
      return ok ? 0 : 1;
    } finally {
      await mcp?.close();
    }
  }

  const mcp = await connect();
  try {
    await runEval({
      questionFile: cmd.target, arms: cmd.arms, limit: cmd.limit, resumeDir: cmd.resume, until: cmd.until,
      concurrency: cmd.concurrency, maxToolCalls: cmd.maxCalls, runRoot: RUN_ROOT,
      mcp, llm: llmFor(config.llmModel), judgeLlm: llmFor(config.judgeModel), out,
    });
    return 0;
  } finally {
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
