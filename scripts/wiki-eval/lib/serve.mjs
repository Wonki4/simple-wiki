// serve: 위키에 할 일을 묻고, 받은 일 하나를 돌려 올리고, 다시 묻는다. 지켜보는 사람이 없으므로
// 어떤 실패도 이력 화면의 실패·덜 풀림·중단됨으로 남기고 루프는 이어 간다. 위키 문서는 고치지 않는다.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARM_LABELS } from "./arms.mjs";
import { probeFailureText, probeToolCalling } from "./check.mjs";
import { createPublisher, failedPayload, runStatus } from "./publish.mjs";
import { runEval } from "./run.mjs";
import { runDirStamp } from "./runfiles.mjs";

const ARMS = Object.keys(ARM_LABELS);
const REQUEST_TIMEOUT_MS = 30_000;
const REASON_CHARS = 500; // 서버가 받는 중단 이유의 한도
const QUESTION_SETS = "question-sets";
const MISMATCH = "질문 세트의 내용이 서버가 알려 준 것과 다릅니다.";
const NO_RUN_DIR = "실행 폴더가 없어 이어 돌릴 수 없습니다.";
const PAST_END = "끝 시각이 지나 시작하지 않습니다.";

// 측정 API 호출 실패. 글은 응답 코드와 서버의 error 글, 또는 "연결 실패"뿐이다.
// opened: failStart가 실행 줄은 열었는데 실패 결과를 올리지 못했다(서버에 도는 중인 줄이 남았다).
export class EvalApiError extends Error {
  constructor(message, retryable) {
    super(message);
    this.name = "EvalApiError";
    this.retryable = retryable;
    this.opened = false;
  }
}

// 연결 실패, 5xx, 408, 429만 나중에 다시 해 볼 만하다(publish.mjs의 finishOnce와 같은 기준).
const isTransient = (status) => status === 408 || status === 429 || status >= 500;

const oneLine = (text, max = REASON_CHARS) => [...String(text).replace(/\r\n|\r|\n/g, " ")].slice(0, max).join("");

// 위키의 측정 API를 부른다. 토큰과 주소는 오류 글에 넣지 않는다.
export function createEvalApi({ wikiUrl, token, fetchImpl = fetch }) {
  async function request(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${wikiUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { "content-type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new EvalApiError("연결 실패", true);
    }
    let json = null;
    try {
      json = await res.json();
    } catch {}
    if (!res.ok) {
      const detail = typeof json?.error === "string" ? ` ${json.error}` : "";
      throw new EvalApiError(`HTTP ${res.status}${detail}`, isTransient(res.status));
    }
    if (json === null || typeof json !== "object") throw new EvalApiError("응답을 읽을 수 없습니다", false);
    return json;
  }

  const enc = encodeURIComponent;
  return {
    next: () => request("GET", "/api/eval/next"),
    questionSet: (id) => request("GET", `/api/eval/question-sets/${enc(id)}`),
    abandon: (runId, reason) => request("POST", `/api/eval/runs/${enc(runId)}/abandon`, { reason: oneLine(reason) }),
    // 돌리기 전에 실패한 일을 이력에 남긴다: 실행 줄을 하나 열고 곧바로 실패로 닫는다.
    async failStart({ job, questionCount, failure, now = new Date() }) {
      const total = questionCount * ARMS.length;
      const opened = await request("POST", "/api/eval/runs", {
        key: randomUUID(), space: job.space, trigger: "auto", runId: `preflight-${runDirStamp(now)}`, startedAt: now.toISOString(),
        model: job.model, judgeModel: job.judgeModel, arms: ARMS, questionCount, questionSha256: job.questionSet.sha256,
        total, done: 0, questionSetId: job.questionSet.id,
      });
      if (typeof opened.id !== "string") throw new EvalApiError("응답에 id가 없습니다", false);
      try {
        await request("POST", `/api/eval/runs/${enc(opened.id)}/result`, failedPayload({ failure, done: 0, total }));
      } catch (e) {
        e.opened = true;
        throw e;
      }
    },
  };
}

// <runRoot>/*/publish.json의 id가 serverRunId인 폴더. 없으면 null. 읽을 수 없는 publish.json은 건너뛴다.
export function findRunDir(runRoot, serverRunId) {
  if (typeof serverRunId !== "string" || !serverRunId) return null;
  let entries;
  try {
    entries = readdirSync(runRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === QUESTION_SETS) continue;
    const dir = join(runRoot, entry.name);
    let saved;
    try {
      saved = JSON.parse(readFileSync(join(dir, "publish.json"), "utf8"));
    } catch {
      continue;
    }
    if (saved?.id === serverRunId) return dir;
  }
  return null;
}

// 받은 글자 그대로 <runRoot>/question-sets/<id>.json에 쓴다. 같은 내용이 이미 있으면 그대로 둔다.
function saveQuestionSet(runRoot, id, content) {
  const dir = join(runRoot, QUESTION_SETS);
  const file = join(dir, `${encodeURIComponent(id)}.json`);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(file) || readFileSync(file, "utf8") !== content) writeFileSync(file, content, "utf8");
  return file;
}

// 끝 시각. 읽을 수 없으면 이미 지난 것으로 본다(시간대 밖에서 새 쌍을 시작하지 않게).
function untilOf(windowEnd) {
  const at = new Date(windowEnd ?? 0);
  return Number.isNaN(at.getTime()) ? new Date(0) : at;
}

// 사전 확인의 실패 가운데 기다려도 나아지지 않는 것: 도구 호출을 돌려주지 않음, 4xx(모델 이름이 틀린 경우 등).
// 그 밖의 것(연결 실패, 시간 초과, 5xx, 429, 올바르지 않은 응답 등)은 잠깐의 장애로 본다.
const isLastingProbeFailure = (probe) => probe.noTools === true || probe.error?.kind === "llm_4xx";

// 일 하나를 끝까지 한다. 던지지 않는다.
// probeGraceMs: 새 일의 사전 확인이 잠깐의 장애로 실패하면, 같은 조합이 처음 실패한 때부터 이만큼은 줄을 남기지 않고 기다린다.
export function createJobRunner({
  runRoot, wikiUrl, token, api, connect, llmFor, out, shouldStop, sleep, now = () => new Date(), pollMs = 60_000, beatMs = 60_000,
  probeGraceMs = 10 * 60_000,
}) {
  // 조합(스페이스, 모델)마다 사전 확인이 잠깐의 장애로 실패한 처음과 마지막 시각(ms). 통과하거나 실패 줄을 남기면 지운다.
  // 마지막 실패에서 probeGraceMs보다 오래 지나 다시 실패하면(시간대가 끝났거나 그 조합을 한동안 받지 않았으면) 처음부터 다시 센다.
  const probeFailing = new Map();
  // 아래 둘은 서버의 줄을 만들었거나 바꿨으면 true를 돌려준다.
  async function failStart(job, questionCount, failure) {
    try {
      await api.failStart({ job, questionCount, failure, now: now() });
      return true;
    } catch (e) {
      out(`시작 실패를 올리지 못했습니다: ${e.message}`);
      return e?.opened === true;
    }
  }

  async function abandon(runId, reason) {
    try {
      await api.abandon(runId, reason);
      return true;
    } catch (e) {
      out(`중단을 올리지 못했습니다: ${e.message}`);
      return false;
    }
  }

  // 결과를 올린다. 다시 해 볼 만한 실패면 pollMs를 쉬고 다시(멈춤 표시가 켜지면 그만), 아니면 중단됨으로 알린다.
  // 이 일에서 서버의 줄을 만들었거나 바꿨으면 true. written()은 publisher의 시작·결과 요청이 받아들여진 적이 있는지.
  async function upload(job, publisher, result, written) {
    const status = runStatus(result);
    for (;;) {
      const r = await publisher.finishOnce({ runDir: result.runDir, summary: result.summary, status });
      if (r.ok) {
        out(`결과를 올렸습니다: 실행 ${publisher.runId()} (${status})`);
        return true;
      }
      if (!r.retryable) {
        const reason = `결과를 올리지 못했습니다: ${r.message}`;
        out(reason);
        const id = publisher.runId() ?? job.runId;
        const abandoned = id ? await abandon(id, reason) : false;
        return written() || abandoned;
      }
      if (shouldStop()) {
        out(`결과를 올리지 못한 채 멈춥니다: ${r.message}`);
        return written();
      }
      out(`결과를 올리지 못했습니다(${pollMs / 1000}초 뒤 다시): ${r.message}`);
      await sleep(pollMs);
    }
  }

  // 서버에 줄을 만들거나 바꿨으면 true, 아무 줄도 남기지 못했으면 false.
  async function work(job, windowEnd) {
    const resume = job.kind === "resume";
    out(`일을 받았습니다: ${job.space} · ${job.model}${resume ? ` · 이어 돌리기 ${job.runId}` : ""}`);

    let resumeDir;
    if (resume) {
      resumeDir = findRunDir(runRoot, job.runId);
      if (!resumeDir) {
        out(`이어 돌리지 않습니다: ${NO_RUN_DIR}`);
        return await abandon(job.runId, NO_RUN_DIR);
      }
    }

    let set;
    try {
      set = await api.questionSet(job.questionSet.id);
    } catch (e) {
      out(`질문 세트를 받지 못했습니다: ${e.message}`);
      return false;
    }
    const content = typeof set.content === "string" ? set.content : null;
    const sha = content === null ? null : createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex");
    if (sha !== job.questionSet.sha256) {
      out(`돌리지 않습니다: ${MISMATCH}`);
      // 이어 돌리기는 새 줄을 열지 않고 그 실행을 닫는다(덜 풀림으로 두면 곧바로 같은 일이 다시 온다).
      return resume ? await abandon(job.runId, MISMATCH) : await failStart(job, set.questionCount, MISMATCH);
    }
    const questionFile = saveQuestionSet(runRoot, job.questionSet.id, content);

    const llm = llmFor(job.model);
    const judgeLlm = job.judgeModel === job.model ? llm : llmFor(job.judgeModel);
    const combo = JSON.stringify([job.space, job.model]);
    for (const client of job.judgeModel === job.model ? [llm] : [llm, judgeLlm]) {
      const probe = await probeToolCalling(client);
      if (!probe) continue;
      const failure = probeFailureText(client.model, probe);
      if (resume) {
        out(`돌리지 않습니다: ${failure}`);
        return false; // 다음에 물으면 같은 실행이 다시 온다
      }
      if (!isLastingProbeFailure(probe)) {
        const at = now().getTime();
        const seen = probeFailing.get(combo);
        const first = seen && at - seen.last <= probeGraceMs ? seen.first : at;
        probeFailing.set(combo, { first, last: at });
        if (at - first < probeGraceMs) {
          out(`기다립니다: ${failure}`);
          return false; // 줄을 만들지 않았으므로 쉬고 다시 묻는다
        }
      }
      probeFailing.delete(combo);
      out(`돌리지 않습니다: ${failure}`);
      return await failStart(job, set.questionCount, failure);
    }
    probeFailing.delete(combo);

    let mcp;
    try {
      mcp = await connect();
    } catch (e) {
      out(`MCP 서버에 붙지 못했습니다: ${e?.message ?? e}`);
      return false;
    }

    // publisher는 쓰기 실패를 삼키므로, 실행 줄을 열거나 결과를 올린 요청이 실제로 받아들여졌는지를 여기서 본다.
    let rowWritten = false;
    const watchedFetch = async (url, init) => {
      const res = await fetch(url, init);
      if (res.ok && init?.method === "POST" && /\/api\/eval\/runs(\/[^/]+\/result)?$/.test(String(url))) rowWritten = true;
      return res;
    };
    const publisher = createPublisher({
      wikiUrl, token, out, trigger: "auto", questionSetId: job.questionSet.id, fetchImpl: watchedFetch,
    });
    const heartbeat = setInterval(() => publisher.beat(), beatMs);
    heartbeat.unref?.();
    try {
      // 받은 뒤 질문 세트와 사전 확인을 하는 사이에 끝 시각이 지났으면 줄을 열지 않는다(덜 풀림 0/N만 남지 않게).
      if (untilOf(windowEnd).getTime() <= now().getTime()) {
        out(PAST_END);
        return false;
      }
      let result;
      try {
        result = await runEval({
          questionFile, concurrency: job.concurrency, until: untilOf(windowEnd), resumeDir, runRoot,
          mcp, llm, judgeLlm, out, shouldStop,
          onStart: (s) => publisher.start(s),
          onProgress: (p) => publisher.progress(p),
        });
      } catch (e) {
        const failure = e?.message ?? String(e);
        out(`실행이 멈췄습니다: ${failure}`);
        // 이 일에서 연 줄이 있으면 그 줄을 실패로 닫는다. 없으면 이어 돌리기는 중단됨, 새 일은 시작 실패로 남긴다.
        if (rowWritten) {
          await publisher.fail(failure);
          return true;
        }
        return resume ? await abandon(job.runId, failure) : await failStart(job, set.questionCount, failure);
      }
      return await upload(job, publisher, result, () => rowWritten);
    } finally {
      clearInterval(heartbeat);
      try {
        await mcp.close?.();
      } catch {}
    }
  }

  return async function runJob(job, windowEnd) {
    let touched;
    try {
      touched = await work(job, windowEnd);
    } catch (e) {
      out(`일을 끝내지 못했습니다: ${e?.message ?? e}`);
      touched = false;
    }
    // 아무 줄도 남기지 못한 일 뒤에는 쉰다. 곧바로 같은 일을 되풀이하지 않게.
    if (!touched) await sleep(pollMs);
  };
}

// 멈춤 표시가 켜질 때까지 묻고 돌린다. 일 하나가 끝나면 쉬지 않고 다시 묻는다.
export async function serveLoop({ api, runJob, out, sleep, shouldStop, pollMs = 60_000 }) {
  while (!shouldStop()) {
    let answer = null;
    try {
      answer = await api.next();
    } catch (e) {
      out(`위키에 닿지 못했습니다: ${e.message}`);
    }
    if (shouldStop()) break; // 묻는 사이에 멈춤 표시가 켜졌으면 받은 일도 시작하지 않는다
    if (answer?.job) {
      await runJob(answer.job, answer.windowEnd);
      continue;
    }
    await sleep(pollMs);
  }
}
