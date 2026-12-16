// MCP 클라이언트와, 일시적 실패를 다시 시도하는 감싸개.
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { InfraError, backoffMs, hideSecret, realSleep } from "./llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SDK_DIR = resolve(HERE, "../../../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client");

// 이 측정이 부를 수 있는 MCP 도구 전부. 모두 읽기 도구다.
export const READ_TOOLS = ["list_spaces", "list_pages", "search_pages", "get_page", "get_page_history", "list_wiki_pages", "get_wiki_page"];

// 읽기 도구가 아닌 이름으로 부르려 했다. 서버에는 아무것도 보내지 않았다.
export class ToolNotAllowedError extends Error {
  constructor(name) {
    super(`읽기 도구가 아니라서 부르지 않습니다: ${name}`);
    this.name = "ToolNotAllowedError";
  }
}

// 모델이 고칠 수 있는 오류의 첫 줄. mcp-server/src/tools.ts와 MCP SDK가 내는 모양이다.
// - toResult: 위키 API가 실패하면 "요청 실패 (HTTP <코드>)". 읽기 API의 400·404는 인자 문제다(409·422는 쓰기 API).
// - SDK의 인자 검증 실패와 없는 도구: "MCP error -32602: …"
// - get_wiki_page: slug와 role을 둘 다 주거나 둘 다 빼면 "slug와 role 중 하나만 지정하세요."
const MODEL_FAULTS = [
  /^요청 실패 \(HTTP (400|404|409|422)\)/,
  /^MCP error -32602:/,
  /^slug와 role 중 하나만 지정하세요\.$/,
];
const AUTH_FAULT = /^요청 실패 \(HTTP (401|403)\)/;

const firstLine = (text) => String(text).split("\n", 1)[0];

// 도구 오류 글을 가른다. "model"은 모델이 봐야 하는 오류, "auth"는 토큰 문제(다시 시도하지 않음),
// "retry"는 그 밖의 모든 것(429, 5xx, 위키에 닿지 못한 MCP 서버의 예외, 알 수 없는 글).
export function classifyToolError(text) {
  const first = firstLine(text);
  if (MODEL_FAULTS.some((re) => re.test(first))) return "model";
  if (AUTH_FAULT.test(first)) return "auth";
  return "retry";
}

function retryKind(text) {
  const first = firstLine(text);
  if (first.startsWith("요청 실패 (HTTP 429)")) return "mcp_429";
  if (/^요청 실패 \(HTTP 5\d\d\)/.test(first)) return "mcp_5xx";
  return "mcp_tool_error";
}

const LABELS = { mcp_429: "요청 제한 (HTTP 429)", mcp_5xx: "서버 오류 (HTTP 5xx)", mcp_conn: "연결 실패", mcp_tool_error: "도구 오류" };

export function withRetry(mcp, { sleep = realSleep, maxAttempts = 5 } = {}) {
  async function callTool(name, args) {
    let kind;
    let detail = "";
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await mcp.callTool(name, args);
        if (!result.isError) return result;
        const cls = classifyToolError(result.text);
        if (cls === "model") return result;
        if (cls === "auth") {
          throw new InfraError("mcp_auth", `MCP 도구 ${name} 호출이 거절되었습니다: ${firstLine(result.text)}. 토큰을 확인하세요.`);
        }
        kind = retryKind(result.text);
        detail = kind === "mcp_tool_error" ? ` (${firstLine(result.text).slice(0, 200)})` : "";
      } catch (e) {
        if (e instanceof InfraError || e instanceof ToolNotAllowedError) throw e;
        kind = "mcp_conn";
        detail = "";
      }
      if (attempt < maxAttempts - 1) await sleep(backoffMs(attempt));
    }
    throw new InfraError(kind, `MCP 도구 ${name} 호출이 ${maxAttempts}번 모두 실패했습니다: ${LABELS[kind]}${detail}`);
  }
  return { ...mcp, callTool };
}

// 연결된 SDK Client를 이 측정이 쓰는 모양으로 감싼다. READ_TOOLS 밖의 이름은 서버에 보내지 않고 던진다.
export async function wrapClient(client) {
  const { tools } = await client.listTools();
  return {
    instructions: client.getInstructions() ?? "",
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async callTool(name, args) {
      if (!READ_TOOLS.includes(name)) throw new ToolNotAllowedError(name);
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
      return { text, isError: r.isError === true };
    },
    async close() {
      await client.close().catch(() => {});
    },
  };
}

// MCP 서버에 연결하지 못했다(서버가 꺼짐, 주소 틀림, 토큰 거절 등).
export class McpConnectError extends Error {
  constructor(message) {
    super(message);
    this.name = "McpConnectError";
  }
}

// 연결 실패를 주소와 원래 메시지로 알린다. 원래 메시지에 토큰이 들어 있으면 가린다.
export function mcpConnectError(url, error, token) {
  const detail = hideSecret(error?.message ?? error, token, "[토큰 가림]");
  return new McpConnectError(`MCP 서버에 연결하지 못했습니다 (${url}): ${detail}`);
}

// SDK는 호출할 때 불러온다. 단위 테스트가 node_modules 없이 이 파일을 가져올 수 있게 하기 위해서다.
export async function connectMcp({ url, token }) {
  let Client;
  let StreamableHTTPClientTransport;
  try {
    ({ Client } = await import(pathToFileURL(resolve(SDK_DIR, "index.js")).href));
    ({ StreamableHTTPClientTransport } = await import(pathToFileURL(resolve(SDK_DIR, "streamableHttp.js")).href));
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
    throw new Error(`mcp-server 의존성이 설치되어 있지 않습니다. ${resolve(HERE, "../../../mcp-server")} 에서 npm install을 먼저 하세요.`);
  }
  const client = new Client({ name: "wiki-eval", version: "0.0.0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
    );
    return await wrapClient(client);
  } catch (e) {
    await client.close().catch(() => {});
    throw mcpConnectError(url, e, token);
  }
}
