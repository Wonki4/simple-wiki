import { NavigationLink as Link } from "@/components/NavigationLink";
import { requireSpaceRole } from "@/lib/access";
import { prisma } from "@/lib/db";
import { formatKstDay } from "@/lib/kst";
import { hasRole } from "@/lib/permissions";
import { WikiIcon } from "@/components/WikiIcon";
import { DoneNotice } from "@/components/DoneNotice";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { spaceVisibilityInfo } from "@/lib/space-visibility";

// 전체 문서는 왼쪽 목록에 있다.
const RECENT_COUNT = 20;

export default async function SpaceHome({ params, searchParams }: {
  params: Promise<{ spaceKey: string }>;
  searchParams: Promise<{ deleted?: string }>;
}) {
  const { spaceKey } = await params;
  const { deleted } = await searchParams;
  const { space, role } = await requireSpaceRole(spaceKey, "viewer");
  const visibility = spaceVisibilityInfo[space.visibility];
  const pages = await prisma.page.findMany({
    where: { spaceId: space.id, deletedAt: null, kind: "document" },
    orderBy: [{ updatedAt: "desc" }, { title: "asc" }],
    take: RECENT_COUNT,
    select: { id: true, slug: true, title: true, updatedAt: true },
  });
  return (
    <main className="collection">
      {deleted && hasRole(role, "editor") && (
        <DoneNotice param="deleted">
          문서를 휴지통으로 옮겼습니다. <Link href={`/s/${spaceKey}/-/trash`}>휴지통 보기</Link>
        </DoneNotice>
      )}
      <div className="document-path" title={visibility.description}>
        <WikiIcon name={visibility.icon} /><span>{visibility.label}</span>
      </div>
      <header className="collection-heading">
        <h1 className="document-title">{space.name}</h1>
        {space.description && <p>{space.description}</p>}
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="documents" canEdit={hasRole(role, "editor")} />
      <h2 className="collection-label">최근 수정한 문서</h2>
      {pages.length > 0 ? (
        <ul className="recent-list">
          {pages.map((p) => (
            <li key={p.id}>
              <Link href={`/s/${spaceKey}/${encodeURIComponent(p.slug)}`}>
                <WikiIcon name="file" /><span>{p.title}</span>
                <time dateTime={p.updatedAt.toISOString()}>{formatKstDay(p.updatedAt)}</time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty-collection">
          <p>아직 문서가 없습니다.</p>
          {hasRole(role, "editor") && <Link href={`/s/${spaceKey}/new`} className="btn btn-primary">첫 문서 작성</Link>}
        </div>
      )}
    </main>
  );
}
