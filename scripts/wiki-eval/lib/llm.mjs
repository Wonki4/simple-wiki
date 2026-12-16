// OpenAI 호환 /chat/completions 클라이언트와 기반 오류 종류.

// kind: llm_429 | llm_5xx | llm_conn | llm_bad_response | llm_4xx | mcp_429 | mcp_5xx | mcp_conn | mcp_tool_error | mcp_auth
export class InfraError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "InfraError";
    this.kind = kind;
  }
}

// 모델의 컨텍스트 한도를 넘었다. 다시 시도해도 소용없다.
export class LlmContextError extends Error {
  constructor(message) {
    super(message);
    this.name = "LlmContextError";
  }
}

const CONTEXT_RE = /context.{0,20}(length|window)|maximum context|too many tokens|prompt is too long/i;
const MAX_RETRY_AFTER_S = 120;

// i번째(0부터) 실패 뒤 대기: 1초에서 두 배씩, 상한 30초.
export function backoffMs(i) {
  return Math.min(1000 * 2 ** i, 30000);
}

export const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// text 안의 secret 값을 mask로 바꾼다. secret이 비어 있으면 그대로.
export const hideSecret = (text, secret, mask) => (secret ? String(text).split(secret).join(mask) : String(text));

export function createLlm({ baseUrl, model, key, sleep = realSleep, maxAttempts = 5, timeoutMs = 600000 }) {
  // 응답 본문이나 예외에서 만든 글은 키를 가린 뒤에 자른다. 자른 자리에 키 조각이 남지 않게 하기 위해서다.
  const clean = (text) => hideSecret(text, key, "[키 가림]");
  const snippet = (text) => clean(text).slice(0, 200);
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;

  async function chat({ messages, tools }) {
    const payload = { model, messages, temperature: 0 };
    if (tools && tools.length > 0) payload.tools = tools;
    const body = JSON.stringify(payload);

    let last;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let wait = backoffMs(attempt);
      let res;
      let text;
      try {
        res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
        text = await res.text();
      } catch (e) {
        const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
        last = new InfraError(
          "llm_conn",
          timedOut
            ? `LLM 요청이 ${timeoutMs}ms 안에 끝나지 않아 시간 초과되었습니다`
            : `LLM 서버에 연결하지 못했습니다: ${clean(e.message)}`,
        );
        res = null;
      }
      if (res) {
        if (res.status === 200) {
          let parsed = null;
          try { parsed = JSON.parse(text); } catch {}
          const message = parsed?.choices?.[0]?.message;
          if (parsed && typeof parsed === "object" && !parsed.error && message) {
            return { message, usage: parsed.usage ?? null };
          }
          last = new InfraError("llm_bad_response", `LLM 응답이 올바르지 않습니다: ${snippet(text)}`);
        } else if ((res.status === 400 || res.status === 413) && CONTEXT_RE.test(text)) {
          let msg = text;
          try { msg = JSON.parse(text)?.error?.message ?? text; } catch {}
          throw new LlmContextError(snippet(msg));
        } else if (res.status === 429) {
          const ra = res.headers.get("retry-after");
          if (ra !== null && /^\d+(\.\d+)?$/.test(ra.trim())) wait = Math.min(Number(ra), MAX_RETRY_AFTER_S) * 1000;
          last = new InfraError("llm_429", `LLM 요청이 너무 많습니다 (HTTP 429): ${snippet(text)}`);
        } else if (res.status >= 500) {
          last = new InfraError("llm_5xx", `LLM 서버 오류 (HTTP ${res.status}): ${snippet(text)}`);
        } else {
          throw new InfraError("llm_4xx", `LLM 요청이 거절되었습니다 (HTTP ${res.status}): ${snippet(text)}`);
        }
      }
      if (attempt < maxAttempts - 1) await sleep(wait);
    }
    throw last;
  }

  return { model, chat };
}
