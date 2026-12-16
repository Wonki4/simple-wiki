// MCP 클라이언트와, 일시적 실패를 다시 시도하는 감싸개.
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { InfraError, backoffMs, realSleep } from "./llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SDK_DIR = resolve(HERE, "../../../mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client");

// 도구 오류 글의 첫 줄이 429나 5xx 실패면 "retry", 나머지는 모델이 봐야 하므로 "model".
export function classifyToolError(text) {
  const first = String(text).split("\n", 1)[0];
  return /^요청 실패 \(HTTP (429|5\d\d)\)/.test(first) ? "retry" : "model";
}

export function withRetry(mcp, { sleep = realSleep, maxAttempts = 5 } = {}) {
  async function callTool(name, args) {
    let kind;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await mcp.callTool(name, args);
        if (!result.isError || classifyToolError(result.text) !== "retry") return result;
        kind = result.text.startsWith("요청 실패 (HTTP 429)") ? "mcp_429" : "mcp_5xx";
      } catch (e) {
        if (e instanceof InfraError) throw e;
        kind = "mcp_conn";
      }
      if (attempt < maxAttempts - 1) await sleep(backoffMs(attempt));
    }
    const label = { mcp_429: "요청 제한 (HTTP 429)", mcp_5xx: "서버 오류 (HTTP 5xx)", mcp_conn: "연결 실패" }[kind];
    throw new InfraError(kind, `MCP 도구 ${name} 호출이 ${maxAttempts}번 모두 실패했습니다: ${label}`);
  }
  return { ...mcp, callTool };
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
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  const { tools } = await client.listTools();
  return {
    instructions: client.getInstructions() ?? "",
    tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async callTool(name, args) {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
      return { text, isError: r.isError === true };
    },
    async close() {
      await client.close().catch(() => {});
    },
  };
}
