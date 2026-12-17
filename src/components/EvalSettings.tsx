import Link from "next/link";
import type { ReactNode } from "react";
import { saveScheduleAction, saveSettingsAction } from "@/actions/eval";
import { EvalQuestionSetForm } from "@/components/EvalQuestionSetForm";
import { EvalTabs } from "@/components/EvalTabs";
import { historyHref } from "@/lib/eval-history";
import type { EvalOverview } from "@/lib/eval-overview";
import type { EvalSettingsValue, ScheduleRow } from "@/lib/eval-settings";
import { formatEvalTime } from "@/lib/eval-time";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
// 매일인 줄의 요일 칸이 보이는 값. 매주로 바꾸고 저장하면 이 값이 간다.
const DEFAULT_WEEKDAY = 1;

function runnerText(runner: EvalOverview["runner"], timeZone: string): string {
  switch (runner.kind) {
    case "running":
      return `도는 중: ${runner.spaceName} · ${runner.model} · ${runner.done}/${runner.total}`;
    case "idle":
      return "대기 중";
    case "silent":
      return runner.lastSeenAt
        ? `응답 없음: 마지막 응답 ${formatEvalTime(runner.lastSeenAt, timeZone)}`
        : "응답 없음: 아직 응답한 적이 없습니다";
  }
}

function nextText(next: EvalOverview["next"], timeZone: string): string {
  switch (next.kind) {
    case "off":
      return "자동 실행이 꺼져 있습니다";
    case "inside":
      return `지금 시간대 안 (끝 ${formatEvalTime(next.end, timeZone)})`;
    case "at":
      return formatEvalTime(next.start, timeZone);
    case "never":
      return "요일이나 시각이 정해지지 않았습니다";
  }
}

export function EvalSettings({ settings, schedules, overview, timeZone, error, saved }: {
  settings: EvalSettingsValue;
  schedules: ScheduleRow[];
  overview: EvalOverview;
  timeZone: string;
  error: string | null;
  saved: boolean;
}) {
  const last = overview.lastAuto;
  const status: [string, ReactNode][] = [
    ["실행기", runnerText(overview.runner, timeZone)],
    ["다음 실행", nextText(overview.next, timeZone)],
    [
      "마지막 자동 실행",
      last ? (
        <Link href={`${historyHref({ run: last.id })}#run-detail`}>
          {`${formatEvalTime(last.startedAt, timeZone)} · ${last.spaceName} · ${last.model} · ${last.label}`}
        </Link>
      ) : "없음",
    ],
    ["이번 시간대에 남은 일", overview.remaining === null ? "-" : `${overview.remaining}개`],
  ];

  return (
    <>
      <EvalTabs current="settings" />

      {error && <div className="notice notice-warn mt-4" role="alert">{error}</div>}
      {saved && <div className="notice mt-4 border border-[var(--border)]" role="status">저장했습니다.</div>}

      <section className="settings-section">
        <h2 className="section-title">상태</h2>
        <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
          {status.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="muted">{label}</dt>
              <dd className="break-words tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="settings-section">
        <h2 className="section-title">자동 실행</h2>
        <form action={saveSettingsAction} className="mt-4 flex max-w-xl flex-col gap-4">
          <div className="field">
            <label className="inline-flex items-center gap-2">
              <input type="checkbox" name="autoRun" defaultChecked={settings.autoRun} />
              자동 실행 켜기
            </label>
          </div>

          <fieldset className="field">
            <legend className="field-label leading-[1.6]">실행 시간대</legend>
            <div className="flex items-center gap-2">
              <div className="w-40">
                <input type="time" name="windowStart" required defaultValue={settings.windowStart}
                  aria-label="시작 시각" aria-describedby="eval-window-help" className="input tabular-nums" />
              </div>
              <span className="muted" aria-hidden="true">~</span>
              <div className="w-40">
                <input type="time" name="windowEnd" required defaultValue={settings.windowEnd}
                  aria-label="끝 시각" aria-describedby="eval-window-help" className="input tabular-nums" />
              </div>
            </div>
            <p id="eval-window-help" className="settings-help">
              {`끝이 시작보다 이르면 다음 날 끝납니다. 시각은 ${timeZone} 기준입니다.`}
            </p>
          </fieldset>

          <fieldset className="field">
            <legend className="field-label leading-[1.6]">요일</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {WEEKDAYS.map((label, day) => (
                <label key={day} className="inline-flex items-center gap-2">
                  <input type="checkbox" name="weekday" value={String(day)} defaultChecked={settings.weekdays.includes(day)}
                    aria-describedby="eval-weekday-help" />
                  {label}
                </label>
              ))}
            </div>
            <p id="eval-weekday-help" className="settings-help">시간대가 시작하는 날의 요일입니다.</p>
          </fieldset>

          <div>
            <label className="field">
              <span>답 모델</span>
              <input name="models" defaultValue={settings.models.join(", ")} autoComplete="off"
                aria-describedby="eval-models-help" className="input" />
            </label>
            <p id="eval-models-help" className="settings-help">쉼표로 여러 개 적습니다. 스페이스마다 모델별로 한 번씩 잽니다.</p>
          </div>

          <div>
            <label className="field">
              <span>채점 모델</span>
              <input name="judgeModel" defaultValue={settings.judgeModel ?? ""} autoComplete="off"
                aria-describedby="eval-judge-help" className="input" />
            </label>
            <p id="eval-judge-help" className="settings-help">비우면 답 모델이 채점도 합니다.</p>
          </div>

          <div className="field">
            <label htmlFor="eval-concurrency" className="field-label leading-[1.6]">동시에 푸는 수</label>
            <div className="w-24">
              <input id="eval-concurrency" type="number" name="concurrency" min={1} max={16} required
                defaultValue={settings.concurrency} className="input tabular-nums" />
            </div>
          </div>

          <button className="btn btn-primary self-start">저장</button>
        </form>
      </section>

      <section id="spaces" className="settings-section">
        <h2 className="section-title">대상 스페이스</h2>
        {schedules.length === 0 ? (
          <p className="muted mt-2">질문 세트가 올라온 스페이스가 없습니다. 아래에서 질문 세트를 올리세요.</p>
        ) : (
          <div className="settings-table-wrap">
            <table className="dtable settings-table eval-table eval-schedule-table">
              <thead>
                <tr>
                  <th>스페이스</th>
                  <th>질문 세트</th>
                  <th>주기</th>
                  <th>돌리기</th>
                  <th><span className="sr-only">저장</span></th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => {
                  const formId = `schedule-${s.spaceId}`;
                  const uploadedOn = formatEvalTime(s.questionSet.createdAt, timeZone).slice(0, 10);
                  return (
                    <tr key={s.spaceId}>
                      <td data-label="스페이스" className="break-words">
                        {s.spaceName} <span className="muted">{s.spaceKey}</span>
                      </td>
                      <td data-label="질문 세트" className="whitespace-nowrap tabular-nums">
                        {`버전 ${s.questionSet.version} · ${s.questionSet.questionCount}문항 · ${uploadedOn}`}
                      </td>
                      <td data-label="주기">
                        <div className="flex items-center gap-2">
                          <div className="w-24">
                            <select name="cadence" form={formId} defaultValue={s.cadence}
                              aria-label={`${s.spaceName} 주기`} className="select">
                              <option value="daily">매일</option>
                              <option value="weekly">매주</option>
                            </select>
                          </div>
                          <div className="w-20">
                            <select name="weekday" form={formId} defaultValue={String(s.weekday ?? DEFAULT_WEEKDAY)}
                              aria-label={`${s.spaceName} 요일`} className="select">
                              {WEEKDAYS.map((label, day) => <option key={day} value={String(day)}>{label}</option>)}
                            </select>
                          </div>
                        </div>
                      </td>
                      <td data-label="돌리기">
                        <input type="checkbox" name="enabled" form={formId} defaultChecked={s.enabled}
                          aria-label={`${s.spaceName} 돌리기`} />
                      </td>
                      <td data-label="저장" className="settings-row-actions">
                        <form id={formId} action={saveScheduleAction.bind(null, s.spaceId)}>
                          <button className="btn btn-ghost btn-sm">저장</button>
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="settings-section">
        <h2 className="section-title">질문 세트 올리기</h2>
        <EvalQuestionSetForm />
      </section>

      <p className="muted mt-8">{`시각은 ${timeZone} 기준입니다.`}</p>
    </>
  );
}
