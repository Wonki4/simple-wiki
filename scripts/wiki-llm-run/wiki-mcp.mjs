#!/usr/bin/env node
// 실제 MCP 서버에 붙는 얇은 다리. LLM이 셸에서 MCP 도구를 그대로 호출할 수 있게 한다.
//   node wiki-mcp.mjs info                     서버 안내문과 도구 목록(설명·입력 스키마)
//   node wiki-mcp.mjs call <tool> <<'JSON'     표준입력의 JSON을 인자로 도구 호출
//   {...}
//   JSON
// 도구가 오류를 돌려주거나 호출이 실패하면 종료 코드 1로 끝난다.
// 환경 변수: WIKI_MCP_URL(기본 http://localhost:3334/mcp), WIKI_MCP_LOG(기본 .run/calls.jsonl),
//           WIKI_MCP_TOKEN_FILE(기본 .run/token)
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const RUN = resolve(HERE, ".run");
const LOG = process.env.WIKI_MCP_LOG ?? resolve(RUN, "calls.jsonl");
const URL_ = process.env.WIKI_MCP_URL ?? "http://localhost:3334/mcp";
const TOKEN_FILE = process.env.WIKI_MCP_TOKEN_FILE ?? resolve(RUN, "token");
const SDK = resolve(ROOT, "mcp-server/node_modules/@modelcontextprotocol/sdk/dist/esm/client");
const imp = (f) => import(pathToFileURL(resolve(SDK, f)).href);

const [mode, tool] = process.argv.slice(2);
const log = (entry) => {
  mkdirSync(dirname(LOG), { recursive: true });
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
};

if (!(mode === "info" || (mode === "call" && tool))) {
  console.log("사용법: node wiki-mcp.mjs info | node wiki-mcp.mjs call <tool> <<'JSON' ... JSON");
  process.exit(2);
}

let client;
try {
  const { Client } = await imp("index.js");
  const { StreamableHTTPClientTransport } = await imp("streamableHttp.js");
  const token = readFileSync(TOKEN_FILE, "utf8").trim();
  client = new Client({ name: "wiki-mcp-bridge", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(URL_), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );

  if (mode === "info") {
    const { tools } = await client.listTools();
    console.log("# 서버 안내문 (instructions)\n");
    console.log(client.getInstructions());
    console.log("\n# 도구 목록\n");
    for (const t of tools) {
      console.log(`## ${t.name}\n${t.description}\n입력 스키마: ${JSON.stringify(t.inputSchema)}\n`);
    }
  } else {
    const raw = readFileSync(0, "utf8").trim();
    const args = raw ? JSON.parse(raw) : {};
    const started = Date.now();
    const r = await client.callTool({ name: tool, arguments: args });
    const text = (r.content ?? []).map((c) => c.text ?? "").join("\n");
    log({ tool, args, isError: !!r.isError, ms: Date.now() - started, chars: text.length, head: text.slice(0, 300) });
    console.log(r.isError ? `[도구 오류]\n${text}` : text);
    if (r.isError) process.exitCode = 1;
  }
} catch (e) {
  log({ tool: tool ?? mode, isError: true, bridgeError: String(e.message).slice(0, 300) });
  console.log(`[호출 실패] ${e.message}`);
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
}
