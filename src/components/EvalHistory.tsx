import Link from "next/link";
import { Fragment } from "react";
import { EvalTabs } from "@/components/EvalTabs";
import { formatDuration, formatEvalTime } from "@/lib/eval-time";
import { historyHref, statusLabel } from "@/lib/eval-history";
import type { RunDetail, latestByModel, listRuns } from "@/lib/eval-history";

type SpaceRef = { id: string; key: string; name: string };

const PUBLISH_COMMAND = "node scripts/wiki-eval/eval.mjs run <질문 파일> --publish";

function tokenText(value: bigint | null): string {
  return value === null ? "-" : value.toLocaleString("en-US");
}

// 이력 표에 이유를 보이는 실행: 실패했거나 중단됐고 이유가 적혀 있다.
function shownReason(run: { status: string; failure: string | null }): string | null {
  return (run.status === "failed" || run.status === "abandoned") && run.failure ? run.failure : null;
}

export function EvalHistory({ spaces, space, scores, list, model, detail, missingRun, activeModels, now, timeZone }: {
  spaces: SpaceRef[];
  space: SpaceRef | null;
  scores: Awaited<ReturnType<typeof latestByModel>>;
  list: Awaited<ReturnType<typeof listRuns>>;
  model: string | null;
  detail: RunDetail | null;
  missingRun: boolean;
  activeModels: string[];
  now: Date;
  timeZone: string;
}) {
  if (spaces.length === 0 || !space) {
    return (
      <>
        <EvalTabs current="history" />
        <section className="settings-section">
          <p className="muted">아직 올라온 실행이 없습니다.</p>
          <p className="muted mt-2"><code>{PUBLISH_COMMAND}</code></p>
          <p className="muted mt-2">정해진 시간에 알아서 돌리려면 실행 설정에서 자동 실행을 켜세요.</p>
        </section>
      </>
    );
  }

  const dimmed = (m: string) => activeModels.length > 0 && !activeModels.includes(m);

  return (
    <>
      <EvalTabs current="history" />
      <section className="settings-section">
        <form method="get" action="/eval" className="eval-picker flex flex-wrap items-center gap-x-3 gap-y-2">
          <label htmlFor="eval-space">스페이스</label>
          <select id="eval-space" name="space" className="select" defaultValue={space.key}>
            {spaces.map((s) => (
              <option key={s.id} value={s.key}>{s.key} · {s.name}</option>
            ))}
          </select>
          <button className="btn btn-ghost">보기</button>
        </form>
      </section>

      <section className="settings-section">
        <h2 className="section-title">모델별 최근 점수</h2>
        <div className="settings-table-wrap">
          <table className="dtable settings-table eval-table">
            <thead>
              <tr>
                <th>답 모델</th>
                <th>마지막 실행</th>
                <th>정확도 (95% 구간)</th>
                <th>같은 모델의 앞 실행</th>
                <th className="num">지어냄</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.model} className={dimmed(s.model) ? "muted" : undefined}>
                  <td data-label="답 모델" className="break-words">{s.model}</td>
                  <td data-label="마지막 실행" className="whitespace-nowrap tabular-nums">{formatEvalTime(s.run.startedAt, timeZone)}</td>
                  <td data-label="정확도 (95% 구간)" className="whitespace-nowrap tabular-nums">{s.run.accuracyText ?? "-"}</td>
                  <td data-label="같은 모델의 앞 실행" className="whitespace-nowrap tabular-nums">{s.previousAccuracy ?? "첫 실행"}</td>
                  <td data-label="지어냄" className="num whitespace-nowrap tabular-nums">{s.run.fabricated ?? "-"}</td>
                </tr>
              ))}
              {scores.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">끝난 실행이 없습니다.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {scores.some((s) => dimmed(s.model)) && (
          <p className="muted mt-2">흐린 줄은 지금 설정의 답 모델에 없는 모델입니다.</p>
        )}
      </section>

      <section className="settings-section">
        <h2 className="section-title">실행 이력</h2>
        <form method="get" action="/eval" className="eval-picker mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <input type="hidden" name="space" value={space.key} />
          <label htmlFor="eval-model">답 모델</label>
          <select id="eval-model" name="model" className="select" defaultValue={model ?? ""}>
            <option value="">모든 모델</option>
            {list.models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <button className="btn btn-ghost">거르기</button>
        </form>
        <div className="settings-table-wrap">
          <table className="dtable settings-table eval-table">
            <thead>
              <tr>
                <th>시각</th>
                <th>답 모델</th>
                <th>채점 모델</th>
                <th>정확도</th>
                <th className="num">지어냄</th>
                <th>상태</th>
              </tr>
            </thead>
            <tbody>
              {list.runs.map((run) => {
                const reason = shownReason(run);
                return (
                <Fragment key={run.id}>
                <tr aria-current={detail?.id === run.id ? "true" : undefined} className={reason ? "eval-has-reason" : undefined}>
                  <td data-label="시각" className="whitespace-nowrap tabular-nums">
                    <Link
                      href={`${historyHref({ space: space.key, model, page: list.page, run: run.id })}#run-detail`}
                      className={detail?.id === run.id ? "font-semibold" : undefined}
                    >
                      {formatEvalTime(run.startedAt, timeZone)}
                    </Link>
                  </td>
                  <td data-label="답 모델" className="break-words">{run.model}</td>
                  <td data-label="채점 모델" className="break-words">{run.judgeModel}</td>
                  <td data-label="정확도" className="whitespace-nowrap tabular-nums">
                    {run.accuracyText ?? "-"}
                    {run.focusArm !== "wiki-first" && run.focusLabel && <span className="muted"> ({run.focusLabel})</span>}
                  </td>
                  <td data-label="지어냄" className="num whitespace-nowrap tabular-nums">{run.fabricated ?? "-"}</td>
                  <td data-label="상태">
                    {statusLabel(run, now)}
                    {/* 좁은 화면(카드 배치)에서만 보인다. 넓은 화면은 아래의 이유 줄로 보인다. */}
                    {reason && <div className="eval-reason-inline muted whitespace-pre-wrap break-words">{reason}</div>}
                  </td>
                </tr>
                {/* 넓은 화면에서 이유가 칸 폭을 빼앗지 않게, 답 모델 칸부터 끝까지 잇는 줄에 둔다. */}
                {reason && (
                  <tr className="eval-reason-row">
                    <td />
                    <td colSpan={5} className="muted whitespace-pre-wrap break-words">{reason}</td>
                  </tr>
                )}
                </Fragment>
                );
              })}
              {list.runs.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">실행이 없습니다.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {list.totalPages > 1 && (
          <nav className="search-pagination" aria-label="실행 이력 페이지">
            {list.page > 1 && (
              <Link rel="prev" href={historyHref({ space: space.key, model, page: list.page - 1 })}>이전</Link>
            )}
            <span aria-current="page">{list.page} / {list.totalPages} 페이지</span>
            {list.page < list.totalPages && (
              <Link rel="next" href={historyHref({ space: space.key, model, page: list.page + 1 })}>다음</Link>
            )}
          </nav>
        )}
      </section>

      {missingRun && (
        <section id="run-detail" className="settings-section">
          <h2 className="section-title">실행 상세</h2>
          <div className="notice notice-error" role="alert">실행 기록이 없습니다.</div>
        </section>
      )}

      {detail && <RunDetailView detail={detail} space={space} now={now} timeZone={timeZone} />}

      <p className="muted mt-8">시각은 {timeZone} 기준입니다.</p>
    </>
  );
}

function RunDetailView({ detail, space, now, timeZone }: { detail: RunDetail; space: SpaceRef; now: Date; timeZone: string }) {
  const board = detail.board;
  const head: [string, string][] = [
    ["스페이스", `${space.key} · ${space.name}`],
    ["시작 시각", formatEvalTime(detail.startedAt, timeZone)],
    ["상태", statusLabel(detail, now)],
    ...(detail.failure ? [["이유", detail.failure] as [string, string]] : []),
    ["답 모델", detail.model],
    ["채점 모델", detail.judgeModel],
    [
      "질문",
      `${detail.questionSetVersion === null ? "" : `버전 ${detail.questionSetVersion} · `}${detail.questionCount}문항 · ${detail.questionSha256.slice(0, 12)}`,
    ],
    ["걸린 시간", detail.finishedAt ? formatDuration(detail.finishedAt.getTime() - detail.startedAt.getTime()) : "-"],
    [
      "토큰",
      detail.promptTokens === null && detail.completionTokens === null
        ? "-"
        : `입력 ${tokenText(detail.promptTokens)} · 출력 ${tokenText(detail.completionTokens)}`,
    ],
    ["시작 방식", detail.trigger === "manual" ? "명령" : detail.trigger === "auto" ? "자동" : detail.trigger],
    ["진행", `${detail.done}/${detail.total}`],
    ["실행 폴더", detail.clientRunId],
  ];
  const numeric = new Set(["질문", "걸린 시간", "토큰", "진행"]);
  const shown = detail.wrongAnswers.length;

  return (
    <section id="run-detail" className="settings-section">
      <h2 className="section-title">실행 상세</h2>
      <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1">
        {head.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="muted">{label}</dt>
            <dd className={numeric.has(label) ? "break-words tabular-nums" : "break-words"}>{value}</dd>
          </div>
        ))}
      </dl>

      {board?.warning && <div className="notice notice-warn mt-4">{board.warning}</div>}

      {board && (
        <>
          <div className="settings-table-wrap">
            <table className="dtable settings-table eval-table">
              <thead>
                <tr>
                  {board.columns.map((c, i) => (
                    <th key={i} className={i >= 2 ? "num" : undefined}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {board.rows.map((r, i) => {
                  let last = r.cells.length - 1;
                  while (last > 0 && r.cells[last] === "") last--;
                  const shown = r.cells.slice(0, last + 1);
                  const rest = board.columns.length - shown.length;
                  return (
                    <tr key={i}>
                      {shown.map((text, j) => (
                        <td
                          key={j}
                          data-label={board.columns[j]}
                          className={
                            j === 0
                              ? (r.sub ? "whitespace-nowrap pl-6" : "whitespace-nowrap")
                              : j === 1 ? "whitespace-nowrap tabular-nums" : "num whitespace-nowrap tabular-nums"
                          }
                        >
                          {text}
                        </td>
                      ))}
                      {rest > 0 && <td colSpan={rest} />}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted mt-2">{board.counts}</p>
          {board.removed.map((line, i) => (
            <p key={`removed-${i}`} className="muted">{line}</p>
          ))}
          {board.notes.map((line, i) => (
            <p key={`note-${i}`} className="muted">{line}</p>
          ))}
        </>
      )}

      <h3 className="section-title mt-6">틀린 답</h3>
      {shown === 0 ? (
        <p className="muted mt-2">없음</p>
      ) : (
        <>
          {detail.wrongTotal !== null && detail.wrongTotal > shown && (
            <p className="muted mt-2">
              틀린 답 {detail.wrongTotal}개 가운데 {shown}개를 보입니다. 나머지는 실행 폴더의 report.md에 있습니다.
            </p>
          )}
          <div className="settings-table-wrap">
            <table className="dtable settings-table eval-table">
              <thead>
                <tr>
                  <th>질문</th>
                  <th>방식</th>
                  <th>판정</th>
                  <th>원인</th>
                  <th>답</th>
                </tr>
              </thead>
              <tbody>
                {detail.wrongAnswers.map((w, i) => (
                  <tr key={`${w.qid}-${i}`}>
                    <td data-label="질문" className="min-w-[16rem] whitespace-pre-wrap break-words">
                      <span className="muted">{w.qid}</span>{" "}{w.question}
                    </td>
                    <td data-label="방식" className="whitespace-nowrap">{w.armLabel}</td>
                    <td data-label="판정" className="whitespace-nowrap">{w.verdictLabel}</td>
                    <td data-label="원인" className="whitespace-nowrap">{w.causeLabel ?? "-"}</td>
                    <td data-label="답" className="min-w-[16rem] whitespace-pre-wrap break-words">{w.answer ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {detail.wrongAnswers.some((w) => w.answer === null) && (
            <p className="muted mt-2">답이 -인 줄은 답이 없었거나, 90일이 지나 비웠거나, 크기 한도 때문에 싣지 못한 것입니다.</p>
          )}
        </>
      )}
    </section>
  );
}
