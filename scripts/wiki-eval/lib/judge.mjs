// 답 하나를 요점별로 채점한다. 채점자는 submit_verdict 도구로 결과를 낸다.
// 원문과 답은 자르지 않고 그대로 보낸다.
import { parseObject } from "./solve.mjs";

export class JudgeFormatError extends Error {
  constructor() {
    super("채점자가 쓸 수 있는 판정을 돌려주지 않았습니다.");
    this.name = "JudgeFormatError";
  }
}

export const SUBMIT_VERDICT_TOOL = {
  type: "function",
  function: {
    name: "submit_verdict",
    description: "채점 결과를 제출합니다. 한 번만 부릅니다.",
    parameters: {
      type: "object",
      properties: {
        points: {
          type: "array",
          items: { type: "boolean" },
          description: "요점마다 답에 들어 있으면 true. 요점과 같은 순서, 같은 개수",
        },
        contradicts: { type: "boolean", description: "답에 원문과 어긋나는 내용이 있으면 true" },
        note: { type: "string", description: "판정 이유 한 문장" },
      },
      required: ["points", "contradicts", "note"],
    },
  },
};

const SYSTEM_PROMPT = [
  "당신은 채점자입니다. 아래 원문만을 기준으로 답을 채점하고 결과를 `submit_verdict` 도구로 제출합니다.",
  "- points: 요점마다, 답에 그 요점이 들어 있으면 true입니다. 표현이 달라도 뜻이 같으면 true입니다.",
  "- contradicts: 답에 원문과 어긋나는 내용이 있으면 true입니다. 원문에 없는 내용을 덧붙인 것만으로는 어긋남이 아닙니다.",
  "- 원문에 값이 바뀐 이력이 적혀 있으면 지금 기준 값이 맞는 값입니다. 옛 값을 지금 값처럼 말했으면 어긋남입니다.",
].join("\n");

const TEXT_NUDGE = "채점 결과는 submit_verdict 도구로 제출하세요.";

function userText(question, answer, sources) {
  const points = question.points.map((p, i) => `${i + 1}. ${p}`).join("\n");
  const blocks = [`질문: ${question.question}`, `요점:\n${points}`];
  sources.forEach((s, i) => blocks.push(`원문 ${i + 1}: ${s.title} (${s.slug})\n${s.content}`));
  blocks.push(`답:\n${answer}`);
  return blocks.join("\n\n");
}

// 첫 submit_verdict 호출에서 판정을 읽는다. 쓸 수 없으면 null.
function readVerdict(message, pointCount) {
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const tc = toolCalls.find((c) => c.function?.name === "submit_verdict");
  if (!tc) return null;
  const a = parseObject(tc.function.arguments);
  if (!a) return null;
  if (!Array.isArray(a.points) || a.points.length !== pointCount) return null;
  if (!a.points.every((p) => typeof p === "boolean")) return null;
  if (typeof a.contradicts !== "boolean") return null;
  return { points: a.points, contradicts: a.contradicts, note: typeof a.note === "string" ? a.note : "" };
}

export async function judgeOne({ question, answer, sources, llm }) {
  const n = question.points.length;
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userText(question, answer, sources) },
  ];
  const tools = [SUBMIT_VERDICT_TOOL];

  const first = (await llm.chat({ messages, tools })).message;
  const ok = readVerdict(first, n);
  if (ok) return ok;

  messages.push(first);
  const toolCalls = Array.isArray(first.tool_calls) ? first.tool_calls : [];
  if (toolCalls.length > 0) {
    const content = `submit_verdict 인자가 올바르지 않습니다. points는 요점 ${n}개와 같은 순서, 같은 개수의 true/false여야 합니다.`;
    for (const tc of toolCalls) messages.push({ role: "tool", tool_call_id: tc.id, content });
  } else {
    messages.push({ role: "user", content: TEXT_NUDGE });
  }

  const second = (await llm.chat({ messages, tools })).message;
  const retry = readVerdict(second, n);
  if (retry) return retry;
  throw new JudgeFormatError();
}
