import Link from "next/link";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { WikiIcon } from "@/components/WikiIcon";
import { listReadableSpaces, requireSpaceRole } from "@/lib/access";
import { formatKstDay } from "@/lib/kst";
import { listOrphanPages } from "@/lib/orphan-pages";
import { hasRole } from "@/lib/permissions";

export const metadata = { title: "링크되지 않은 문서" };

export default async function OrphanPages({ params }: { params: Promise<{ spaceKey: string }> }) {
  const { spaceKey } = await params;
  const { space, session, role } = await requireSpaceRole(spaceKey, "viewer");
  const pages = await listOrphanPages(space, await listReadableSpaces(session));
  const home = `/s/${spaceKey}`;
  return (
    <main className="collection">
      <Link href={home} className="crumb">← {space.name}</Link>
      <header className="collection-heading">
        <h1 className="document-title">링크되지 않은 문서</h1>
        <p>다른 문서에서 링크하지 않아 찾기 어려울 수 있는 문서입니다. 내가 읽을 수 없는 문서의 링크는 세지 않습니다.</p>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="orphan-pages" canEdit={hasRole(role, "editor")} />
      {pages.length === 0 ? <p className="empty-collection">링크되지 않은 문서가 없습니다.</p> : <>
        <h2 className="collection-label">링크되지 않은 문서 {pages.length}개</h2>
        <ul className="recent-list">
          {pages.map(page => (
            <li key={page.slug}>
              <Link href={`${home}/${encodeURIComponent(page.slug)}`}>
                <WikiIcon name="file" /><span>{page.title}</span>
                <time dateTime={page.updatedAt.toISOString()}>{formatKstDay(page.updatedAt)}</time>
              </Link>
            </li>
          ))}
        </ul>
      </>}
    </main>
  );
}
