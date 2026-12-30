import Link from "next/link";
import { AnswerReportList, reportStatus } from "@/components/AnswerReportList";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { requireSpaceRole } from "@/lib/access";
import { listReports } from "@/lib/answer-report-read";
import { evalTimeZone } from "@/lib/eval-time";
import { hasRole } from "@/lib/permissions";
import { parseSearchPage } from "@/lib/search";

type Params = Partial<Record<"status" | "page" | "notice", string | string[]>>;

export const metadata = { title: "틀린 답·못 찾은 질문" };

export default async function AnswerReportsPage({ params, searchParams }: {
  params: Promise<{ spaceKey: string }>;
  searchParams: Promise<Params>;
}) {
  const { spaceKey } = await params;
  const query = await searchParams;
  const { session, space, role } = await requireSpaceRole(spaceKey, "viewer");
  const canManage = hasRole(role, "admin");
  const status = reportStatus(query.status);
  const data = await listReports({
    session,
    spaceId: space.id,
    status,
    page: (typeof query.page === "string" ? parseSearchPage(query.page) : null) ?? 1,
    showAsker: canManage,
  });
  return (
    <main className="collection">
      <Link href={`/s/${space.key}`} className="crumb">← {space.name}</Link>
      <header className="collection-heading">
        <h1 className="document-title">틀린 답·못 찾은 질문</h1>
        <p>Claude가 틀리게 답했거나 답할 문서를 찾지 못한 질문입니다. 아는 내용이면 문서를 고치거나 새로 써 주세요.</p>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="answer-reports" canEdit={hasRole(role, "editor")} />
      <AnswerReportList data={data} status={status} spaceKey={space.key}
        canHandle={hasRole(role, "editor")} canManage={canManage}
        notice={typeof query.notice === "string" ? query.notice : null} timeZone={evalTimeZone()} />
    </main>
  );
}
