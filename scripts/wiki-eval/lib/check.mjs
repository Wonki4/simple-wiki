// 측정 전에 설정을 확인한다: 질문 파일, MCP 연결과 읽기 전용 토큰, 읽기 도구, 뺄 질문 미리 보기, LLM 도구 호출.
import { readFileSync } from "node:fs";
import { QuestionFileError, parseQuestionFile, partitionBySources } from "./questions.mjs";
import { isStaleQuestion } from "./metrics.mjs";
import { InfraError } from "./llm.mjs";
import { McpConnectError, READ_TOOLS } from "./mcp.mjs";
import { buildCtx, sourceVersions } from "./run.mjs";

const PING_TOOL = {
  type: "function",
  function: { name: "ping", description: "연결 시험용 도구입니다. 인자가 없습니다.", parameters: { type: "object", properties: {} } },
};

function previewLines(questions, ctx) {
  const { runnable, removed } = partitionBySources(questions, sourceVersions(ctx));
  const lines = [`뺀 질문: 근거 원문이 없어짐 ${removed.missing.length} · 근거 원문이 바뀜 ${removed.changed.length}`];
  const parts = [];
  if (removed.missing.length) parts.push(`없어짐: ${removed.missing.map((r) => r.id).join(", ")}`);
  if (removed.changed.length) parts.push(`바뀜: ${removed.changed.map((r) => r.id).join(", ")}`);
  if (parts.length) lines.push(`  ${parts.join(" · ")}`);
  const stale = runnable.filter((q) => q.expect === "answer" && isStaleQuestion(q, ctx)).map((q) => q.id);
  lines.push(stale.length ? `뒤처진 위키 질문 ${stale.length}개: ${stale.join(", ")}` : "뒤처진 위키 질문 0개");
  return lines;
}

// 모델에게 ping 도구를 부르게 한다. 도구 호출이 오면 null, 아니면 무엇이 잘못됐는지.
export async function probeToolCalling(llm) {
  try {
    const { message } = await llm.chat({ messages: [{ role: "user", content: "ping 도구를 호출하세요." }], tools: [PING_TOOL] });
    return Array.isArray(message?.tool_calls) && message.tool_calls.length > 0 ? null : { noTools: true };
  } catch (e) {
    return { error: e };
  }
}

const errorText = (e) => (e instanceof InfraError ? `엔드포인트 오류 (${e.kind}): ${e.message}` : `엔드포인트 오류: ${e.message}`);

// probeToolCalling이 돌려준 실패를 한 줄로 쓴다. 모델 이름을 끝에 붙인다.
export function probeFailureText(model, result) {
  return result.noTools ? `도구 호출을 돌려주지 않았습니다 (${model})` : `${errorText(result.error)} (${model})`;
}

// 한 단계마다 "통과:" 또는 "실패:"로 한 줄을 찍는다. 한 단계가 실패해도 이어지는 독립된 단계는 한다.
// mcp가 null이면(연결 실패) mcpError의 메시지를 알린다. judgeLlm의 모델이 llm과 다를 때만 채점 모델도 확인한다.
export async function checkSetup({ questionFile, mcp, llm, judgeLlm = null, out, mcpError = null }) {
  let ok = true;
  const fail = (text) => {
    ok = false;
    out(`실패: ${text}`);
  };

  let file = null;
  try {
    file = parseQuestionFile(readFileSync(questionFile, "utf8"));
    out(`통과: 질문 파일 (질문 ${file.questions.length}개)`);
  } catch (e) {
    if (!(e instanceof QuestionFileError)) fail(`질문 파일을 읽을 수 없습니다 (${questionFile})`);
    else {
      fail(`질문 파일이 올바르지 않습니다 (${e.errors.length}건)`);
      for (const problem of e.errors) out(`  - ${problem}`);
    }
  }

  if (!mcp) fail(mcpError instanceof McpConnectError ? mcpError.message : `MCP 연결: ${mcpError?.message ?? "연결하지 못했습니다"}`);
  else {
    let ctx = null;
    if (file) {
      try {
        ctx = await buildCtx({ mcp, space: file.space, questions: file.questions });
        out(`통과: MCP 연결, 읽기 전용 토큰 (${file.space})`);
      } catch (e) {
        fail(e.message);
      }
    }
    const names = new Set(mcp.tools.map((t) => t.name));
    const missing = READ_TOOLS.filter((name) => !names.has(name));
    if (missing.length) fail(`읽기 도구가 없습니다: ${missing.join(", ")}`);
    else out(`통과: 읽기 도구 ${READ_TOOLS.length}개`);
    if (ctx) for (const line of previewLines(file.questions, ctx)) out(line);
  }

  const answer = await probeToolCalling(llm);
  if (!answer) out(`통과: LLM 도구 호출 (${llm.model})`);
  else if (answer.noTools) fail("LLM 엔드포인트가 도구 호출을 돌려주지 않았습니다.");
  else fail(`LLM ${errorText(answer.error)}`);

  if (judgeLlm && judgeLlm.model !== llm.model) {
    const label = `채점 모델 도구 호출 (${judgeLlm.model})`;
    const judged = await probeToolCalling(judgeLlm);
    if (!judged) out(`통과: ${label}`);
    else if (judged.noTools) fail(`${label}: 엔드포인트가 도구 호출을 돌려주지 않았습니다.`);
    else fail(`${label}: ${errorText(judged.error)}`);
  }
  return ok;
}
