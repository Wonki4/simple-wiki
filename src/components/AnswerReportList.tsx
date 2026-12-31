import Link from "next/link";
import type { ReactNode } from "react";
import { clearReportAction, handleReportAction } from "@/actions/answer-reports";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import type { ReportDocument, ReportPage, ReportRow, ReportStatus } from "@/lib/answer-report-read";
import { formatEvalTime } from "@/lib/eval-time";
import styles from "./AnswerReportList.module.css";

const KIND_LABEL = { wrong: "틀림", not_found: "못 찾음" } as const;
const TABS = [["open", "처리 안 됨"], ["done", "처리함"]] as const;
const NOTICES = new Map([
  ["handled", { text: "처리했습니다.", warn: false }],
  ["cleared", { text: "내용을 지웠습니다.", warn: false }],
  ["already", { text: "다른 사람이 이미 처리했습니다.", warn: true }],
  ["gone", { text: "기록이 없거나 볼 수 없습니다.", warn: true }],
]);

export function reportStatus(raw: string | string[] | undefined): ReportStatus {
  return raw === "done" ? "done" : "open";
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function UsedDocument({ doc }: { doc: ReportDocument }) {
  const name = `${doc.title} v${doc.version}`;
  const note = doc.href === null ? "휴지통에 있음"
    : doc.currentVersion !== doc.version ? `지금은 v${doc.currentVersion}` : null;
  return (
    <div>
      {doc.href === null ? name : <Link href={doc.href} prefetch={false} className="linklike">{name}</Link>}
      {note && <span className={styles.note}>{note}</span>}
    </div>
  );
}

function Report({ row, spaceKey, canHandle, canManage, day }: {
  row: ReportRow; spaceKey: string; canHandle: boolean; canManage: boolean; day: (date: Date) => string;
}) {
  const showHandle = canHandle && row.status === "open";
  const showClear = canManage && !row.cleared;
  return (
    <details className={styles.row}>
      <summary>
        <span className={styles.kind} data-kind={row.kind}>{KIND_LABEL[row.kind]}</span>
        <span className={row.cleared ? `${styles.question} muted` : styles.question}>
          {row.cleared ? "내용을 지운 기록" : row.question}
        </span>
        <time dateTime={row.createdAt.toISOString()}>{day(row.createdAt)}</time>
      </summary>
      <div className={styles.body}>
        {/* LLM이 쓴 글이므로 마크다운으로 그리지 않는다. */}
        <dl>
          {row.answer && <Item label="답">{row.answer}</Item>}
          {row.correction && <Item label="맞다고 한 내용">{row.correction}</Item>}
          {row.documents.length > 0 && (
            <Item label="답에 쓴 문서">{row.documents.map((doc, i) => <UsedDocument key={i} doc={doc} />)}</Item>
          )}
          {row.askerName !== undefined && (
            <Item label="질문한 사람">{row.askerName}<span className={styles.note}>관리자에게만 보입니다</span></Item>
          )}
          {row.handledAt && <Item label="처리">{`${row.handledByName} · ${day(row.handledAt)}`}</Item>}
        </dl>
        {(showHandle || showClear) && (
          <div className={styles.actions}>
            {showHandle && (
              <form action={handleReportAction.bind(null, spaceKey, row.id)}>
                <button className="btn btn-primary">처리함으로 바꾸기</button>
              </form>
            )}
            {showClear && (
              <form action={clearReportAction.bind(null, spaceKey, row.id)} className={styles.clear}>
                <ConfirmSubmitButton message="질문과 답을 지웁니다. 되돌릴 수 없습니다. 지울까요?">내용 지우기</ConfirmSubmitButton>
              </form>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

export function AnswerReportList({ data, status, spaceKey, canHandle, canManage, notice, timeZone }: {
  data: ReportPage;
  status: ReportStatus;
  spaceKey: string;
  canHandle: boolean;
  canManage: boolean;
  notice: string | null;
  timeZone: string;
}) {
  const home = `/s/${spaceKey}/-/answer-reports`;
  const pageHref = (page: number) => `${home}?${status === "done" ? "status=done&" : ""}page=${page}`;
  const day = (date: Date) => formatEvalTime(date, timeZone).slice(0, 10);
  const shown = notice === null ? undefined : NOTICES.get(notice);
  return (
    <>
      {shown && (shown.warn
        ? <p className="notice notice-error" role="alert">{shown.text}</p>
        : <p className="notice border border-[var(--border)]" role="status">{shown.text}</p>)}
      <nav className="tabs" aria-label="처리 상태">
        {TABS.map(([id, label]) => (
          <Link key={id} href={id === "done" ? `${home}?status=done` : home} prefetch={false}
            className={status === id ? "tab tab--active" : "tab"} aria-current={status === id ? "page" : undefined}>
            {label} <span className="tab__count">{data.counts[id]}</span>
          </Link>
        ))}
      </nav>
      {data.rows.length === 0 ? <p className="empty-collection">아직 기록이 없습니다.</p>
        : data.rows.map((row) => (
          <Report key={row.id} row={row} spaceKey={spaceKey} canHandle={canHandle} canManage={canManage} day={day} />
        ))}
      {data.totalPages > 1 && (
        <nav className="search-pagination" aria-label="기록 페이지">
          {data.page > 1 && <Link rel="prev" href={pageHref(data.page - 1)}>이전</Link>}
          <span aria-current="page">{data.page} / {data.totalPages} 페이지</span>
          {data.page < data.totalPages && <Link rel="next" href={pageHref(data.page + 1)}>다음</Link>}
        </nav>
      )}
    </>
  );
}
