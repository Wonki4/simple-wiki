// 질문 하나 × 방식 하나의 대화를 끝까지 돌려 Record 하나를 만든다.
// 모델이 도구를 부르고, submit_answer로 답을 내면 끝난다. 도구 결과는 자르지 않는다.
import { armTools, prepareCall, filterResult, rejectResult } from "./arms.mjs";
import { LlmContextError, InfraError } from "./llm.mjs";
import { nfc } from "./questions.mjs";

export const SUBMIT_ANSWER_TOOL = {
  type: "function",
  function: {
    name: "submit_answer",
    description: "질문에 대한 최종 답을 제출합니다. 한 번만 부릅니다.",
    parameters: {
      type: "object",
      properties: {
        answered: { type: "boolean", description: "읽은 내용에서 답을 찾았으면 true, 답이 없으면 false" },
        answer: { type: "string", description: "답. answered가 false면 무엇이 없는지 한 문장" },
        citations: {
          type: "array",
          items: { type: "string" },
          description: "답의 근거로 읽은 문서나 위키 페이지의 slug",
        },
      },
      required: ["answered", "answer", "citations"],
    },
  },
};

export function systemPrompt(instructions, space) {
  return (
    `${instructions}\n\n---\n` +
    `이 대화에서는 \`${space}\` 스페이스에 대한 질문 하나에 답합니다.\n` +
    "- 쓸 수 있는 도구는 지금 제공된 것뿐입니다.\n" +
    "- 답은 글로 쓰지 말고 `submit_answer` 도구로 한 번 제출합니다.\n" +
    "- 읽은 내용에 답이 없으면 `answered`를 false로 제출합니다."
  );
}

const NUDGE = "답은 submit_answer 도구로 제출하세요.";
const BAD_JSON = "인자가 올바른 JSON이 아닙니다.";
const BAD_SUBMIT = "submit_answer 인자가 올바르지 않습니다. answered(boolean), answer(string), citations(string 배열)이 필요합니다.";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// 도구 인자를 객체로 읽는다. 빈 글은 {}, 이미 객체인 것은 그대로, 그 밖에 객체가 아니면 null.
export function parseObject(raw) {
  if (isObject(raw)) return raw;
  if (typeof raw !== "string") return null;
  if (raw.trim() === "") return {};
  try {
    const v = JSON.parse(raw);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

function describeRead(name, text, ctx) {
  if (name !== "get_wiki_page" && name !== "get_page") return undefined;
  let body;
  try { body = JSON.parse(text); } catch { return undefined; }
  if (!isObject(body) || typeof body.slug !== "string") return undefined;
  const { slug, version } = body;
  if (name === "get_wiki_page") {
    const sources = Array.isArray(body.sources) ? body.sources : [];
    return { kind: "wiki", slug, version, sources: sources.map((s) => ({ slug: s.slug, changed: s.changed })) };
  }
  const key = nfc(slug);
  if ([...ctx.wikiPageSlugs].some((s) => nfc(s) === key)) {
    return { kind: "wiki", slug: slug.startsWith("wiki-") ? slug.slice("wiki-".length) : slug, version };
  }
  return { kind: "document", slug, version };
}

function addUsage(total, usage) {
  if (!usage || typeof usage !== "object") return total;
  const sum = total ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  for (const k of Object.keys(sum)) sum[k] += Number(usage[k]) || 0;
  return sum;
}

export async function solveOne({ question, arm, ctx, llm, mcp, maxToolCalls = 20 }) {
  const startedAt = Date.now();
  const at = new Date(startedAt).toISOString();
  const messages = [
    { role: "system", content: systemPrompt(mcp.instructions, ctx.space) },
    { role: "user", content: question.question },
  ];
  const tools = [...armTools(arm, mcp.tools), SUBMIT_ANSWER_TOOL];
  const calls = [];
  let usage = null;
  let formatProblems = 0;

  const finish = (fields) => ({
    qid: question.id,
    arm,
    ...fields,
    calls,
    usage,
    model: llm.model,
    at,
    ms: Date.now() - startedAt,
  });

  // 형식 문제는 한 번까지 봐준다. true면 두 번째라서 끝내야 한다.
  const secondFormatProblem = () => ++formatProblems >= 2;

  try {
    for (;;) {
      let reply;
      try {
        reply = await llm.chat({ messages, tools });
      } catch (e) {
        if (e instanceof LlmContextError) {
          const largest = calls.reduce((a, c) => (a === null || c.chars > a.chars ? c : a), null);
          return finish({
            status: "failed",
            failure: "context",
            contextChars: calls.reduce((n, c) => n + c.chars, 0),
            largestCall: largest ? { name: largest.name, chars: largest.chars } : null,
          });
        }
        throw e;
      }
      usage = addUsage(usage, reply.usage);
      const message = reply.message;
      messages.push(message);

      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (toolCalls.length === 0) {
        if (secondFormatProblem()) return finish({ status: "failed", failure: "format" });
        messages.push({ role: "user", content: NUDGE });
        continue;
      }

      let badSubmit = false;
      for (const tc of toolCalls) {
        const name = tc.function?.name;
        const rawArgs = tc.function?.arguments;

        if (name === "submit_answer") {
          const a = parseObject(rawArgs);
          if (a && typeof a.answered === "boolean" && typeof a.answer === "string") {
            const citations = Array.isArray(a.citations) ? a.citations.filter((c) => typeof c === "string") : [];
            return finish({ status: a.answered ? "answered" : "declined", answer: a.answer, citations });
          }
          messages.push({ role: "tool", tool_call_id: tc.id, content: BAD_SUBMIT });
          badSubmit = true;
          continue;
        }

        if (calls.length >= maxToolCalls) return finish({ status: "failed", failure: "limit" });

        const t0 = Date.now();
        const args = parseObject(rawArgs);
        let call;
        let content;
        if (!args) {
          content = BAD_JSON;
          call = { name, args: rawArgs, ms: Date.now() - t0, chars: content.length, isError: true };
        } else {
          const prepared = prepareCall(arm, name, args, ctx);
          if (prepared.denied) {
            content = prepared.denied;
            call = { name, args, ms: Date.now() - t0, chars: content.length, isError: true, denied: true };
          } else {
            const res = await mcp.callTool(name, prepared.args);
            const rejected = res.isError ? null : rejectResult(arm, name, res.text, ctx);
            if (rejected) {
              content = rejected;
              call = { name, args: prepared.args, ms: Date.now() - t0, chars: content.length, isError: true, denied: true };
            } else {
              content = filterResult(arm, name, res.text, { isError: !!res.isError });
              call = { name, args: prepared.args, ms: Date.now() - t0, chars: content.length, isError: !!res.isError };
              if (!res.isError) {
                const read = describeRead(name, content, ctx);
                if (read) call.read = read;
              }
            }
          }
        }
        calls.push(call);
        messages.push({ role: "tool", tool_call_id: tc.id, content });
      }

      if (badSubmit && secondFormatProblem()) return finish({ status: "failed", failure: "format" });
    }
  } catch (e) {
    if (e instanceof InfraError) return finish({ status: "infra", infra: e.kind });
    throw e;
  }
}
