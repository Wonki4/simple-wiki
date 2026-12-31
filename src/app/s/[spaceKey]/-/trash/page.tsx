import Link from "next/link";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { SubmitButton } from "@/components/SubmitButton";
import { requireSpaceRole } from "@/lib/access";
import { formatKstTime } from "@/lib/kst";
import { listPageTrash } from "@/lib/page-trash";
import { restoreFromTrash } from "@/actions/pages";
import { wikiPath } from "@/lib/wiki-page-slug";

export const metadata = { title: "문서 휴지통" };

export default async function TrashPage({ params, searchParams }: {
  params: Promise<{ spaceKey: string }>;
  searchParams: Promise<{ item?: string; error?: string }>;
}) {
  const { spaceKey } = await params;
  const { item, error } = await searchParams;
  const { space } = await requireSpaceRole(spaceKey, "editor");
  const pages = await listPageTrash(space.id);
  return (
    <main className="collection">
      <Link href={`/s/${spaceKey}`} className="crumb">← {space.name}</Link>
      <header className="collection-heading"><h1 className="document-title">문서 휴지통</h1></header>
      <SpaceCollectionNav spaceKey={space.key} active="trash" canEdit />
      {error === "missing" && <p className="notice notice-error" role="alert">이미 복원했거나 휴지통에 없는 문서입니다.</p>}
      {pages.length === 0 && <p className="muted">휴지통이 비어 있습니다.</p>}
      <ul className="trash-list">
        {pages.map(p => {
          const changeAddress = item === p.id && (error === "taken" || error === "invalid");
          // 위키 페이지 주소는 접두사(wiki-) 없는 path로 받는다. 복원할 때 서버가 접두사를 붙인다.
          const isWiki = p.kind === "wiki";
          const invalidHint = isWiki ? "다른 주소를 입력하세요." : "다른 문서 주소를 입력하세요. new와 settings는 스페이스 화면에서 사용합니다.";
          return <li key={p.id}>
            <div><strong>{p.title}</strong> <span className="meta">/{p.slug}</span>{isWiki && <span className="meta"> · LLM Wiki</span>}</div>
            <p className="meta">{p.parentTitle ?? "최상위"} · 삭제한 사람 {p.deletedBy} · <time dateTime={p.deletedAt.toISOString()}>{formatKstTime(p.deletedAt)}</time></p>
            <form action={restoreFromTrash.bind(null, spaceKey, p.id)}>
              {changeAddress && <>
                <p className="notice notice-error" role="alert">{error === "taken" ? "기존 주소를 다른 문서가 사용 중입니다." : invalidHint}</p>
                <label>복원할 주소 <input name="slug" className="input" required defaultValue={isWiki ? wikiPath(p.slug) : p.slug} /></label>
              </>}
              <SubmitButton aria-label={`${p.title} 복원`} className="btn btn-ghost btn-sm">복원</SubmitButton>
            </form>
          </li>;
        })}
      </ul>
    </main>
  );
}
