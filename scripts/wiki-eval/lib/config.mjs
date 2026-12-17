// 환경 변수와 파일에서 설정을 읽는다. 키·토큰은 파일로만 받고 값은 어디에도 적지 않는다.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TOKEN_FILE = resolve(HERE, "../.run/token");

export class ConfigError extends Error {
  constructor(problems) {
    super(`설정이 올바르지 않습니다:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

// 파일을 읽어 다듬은 내용을 돌려준다. 문제가 있으면 problems에 (내용 없이) 적고 null.
function readSecret(name, path, problems) {
  let text;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    problems.push(`${name}: 파일을 읽을 수 없습니다 (${path})`);
    return null;
  }
  if (!text) {
    problems.push(`${name}: 파일이 비어 있습니다 (${path})`);
    return null;
  }
  return text;
}

const requiredFrom = (env, problems) => (name) => {
  const v = (env[name] ?? "").trim();
  if (!v) problems.push(`${name}: 값이 필요합니다`);
  return v;
};

// EVAL_WIKI_URL: http(s) 주소. 끝의 "/"는 뗀다. 문제가 있으면 problems에 적고 null.
function readWikiUrl(env, problems) {
  const v = requiredFrom(env, problems)("EVAL_WIKI_URL");
  if (!v) return null;
  if (!/^https?:\/\/[^/\s]+/i.test(v)) {
    problems.push("EVAL_WIKI_URL: http(s) 주소여야 합니다");
    return null;
  }
  return v.replace(/\/+$/, "");
}

function readToken(env, problems) {
  const tokenFile = (env.WIKI_MCP_TOKEN_FILE ?? "").trim() || DEFAULT_TOKEN_FILE;
  return readSecret("WIKI_MCP_TOKEN_FILE", tokenFile, problems);
}

// 위키에 올릴 때만 쓰는 설정: 위키 주소와 토큰. LLM 설정은 보지 않는다.
export function loadPublishConfig(env) {
  const problems = [];
  const wikiUrl = readWikiUrl(env, problems);
  const mcpToken = readToken(env, problems);
  if (problems.length) throw new ConfigError(problems);
  return { wikiUrl, mcpToken };
}

// serve가 쓰는 설정. 모델 이름은 서버가 주므로 EVAL_LLM_MODEL, EVAL_JUDGE_MODEL은 읽지 않는다.
export function loadServeConfig(env) {
  const problems = [];
  const wikiUrl = readWikiUrl(env, problems);
  const llmBaseUrl = requiredFrom(env, problems)("EVAL_LLM_BASE_URL");
  const keyFile = (env.EVAL_LLM_KEY_FILE ?? "").trim();
  const llmKey = keyFile ? readSecret("EVAL_LLM_KEY_FILE", keyFile, problems) : null;
  const mcpToken = readToken(env, problems);
  if (problems.length) throw new ConfigError(problems);
  return { wikiUrl, mcpUrl: (env.WIKI_MCP_URL ?? "").trim() || "http://localhost:3334/mcp", mcpToken, llmBaseUrl, llmKey };
}

export function loadConfig(env, { publish = false } = {}) {
  const problems = [];
  const required = requiredFrom(env, problems);
  const llmBaseUrl = required("EVAL_LLM_BASE_URL");
  const llmModel = required("EVAL_LLM_MODEL");
  const keyFile = (env.EVAL_LLM_KEY_FILE ?? "").trim();
  const llmKey = keyFile ? readSecret("EVAL_LLM_KEY_FILE", keyFile, problems) : null;
  const mcpToken = readToken(env, problems);
  const wikiUrl = publish ? readWikiUrl(env, problems) : null;
  if (problems.length) throw new ConfigError(problems);
  return {
    llmBaseUrl,
    llmModel,
    llmKey,
    judgeModel: (env.EVAL_JUDGE_MODEL ?? "").trim() || llmModel,
    mcpUrl: (env.WIKI_MCP_URL ?? "").trim() || "http://localhost:3334/mcp",
    mcpToken,
    wikiUrl,
  };
}
