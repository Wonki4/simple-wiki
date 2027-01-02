import { Fragment } from "react";
import { notFound } from "next/navigation";
import { deleteWikiPageAction } from "@/actions/llm-wiki";
import { ArticleToc } from "@/components/ArticleToc";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import { Disclosure } from "@/components/Disclosure";
import { DocumentLayout } from "@/components/DocumentLayout";
import { EditSourceBadge } from "@/components/EditSourceBadge";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { WikiArticle } from "@/components/WikiArticle";
import { WikiIcon } from "@/components/WikiIcon";
import { requireSpaceRole } from "@/lib/access";
import { documentMetadata } from "@/lib/page-metadata";
import { prisma } from "@/lib/db";
import { formatKstTime } from "@/lib/kst";
import { hasRole } from "@/lib/permissions";
import { wikiSlugOfPath, wikiTabUrl } from "@/lib/wiki-page-slug";
import { getWikiPage } from "@/lib/wiki-pages";
import { renderWikiBody } from "../render";
import styles from "../topics.module.css";

export async function generateMetadata({ params }: { params: Promise<{ spaceKey: string; slug: string }> }) {
  const { spaceKey, slug } = await params;
  return documentMetadata(spaceKey, wikiSlugOfPath(slug));
}

export default async function WikiPageView({ params, searchParams }: {
  params: Promise<{ spaceKey: string; slug: string }>;
  searchParams: Promise<{ changed?: string }>;
}) {
  const { spaceKey, slug: rawPath } = await params;
  const { changed } = await searchParams;
  const { space, session, role } = await requireSpaceRole(spaceKey, "viewer");
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    notFound();
  }
  const wiki = await getWikiPage(space.id, path);
  if (!wiki) notFound();
  const [article, meta] = await Promise.all([
    renderWikiBody(space, session, path, wiki),
    prisma.page.findFirstOrThrow({
      where: { spaceId: space.id, slug: wikiSlugOfPath(path) },
      select: { updatedById: true, updatedSource: true, updatedViaLabel: true },
    }),
  ]);
  const editor = await prisma.user.findUnique({ where: { id: meta.updatedById }, select: { name: true, username: true } });
  const editorName = editor?.name.trim() || editor?.username?.trim() || "알 수 없음";
  const canEdit = hasRole(role, "editor");
  const home = `/s/${encodeURIComponent(space.key)}`;
  const documentUrl = `${home}/${encodeURIComponent(wikiSlugOfPath(wiki.slug))}`;
  const changedSources = wiki.sources.filter(source => source.changed);
  const trashedSources = wiki.sources.filter(source => source.trashed);
  // 인용한 버전과 지금 버전을 나란히 보여 주는 화면. 휴지통에 있는 원문은 이력이 열리지 않아 링크로 두지 않는다.
  const changesUrl = (source: (typeof wiki.sources)[number]) =>
    `${home}/${encodeURIComponent(source.slug)}/history?from=${source.citedVersion}&to=${source.currentVersion}`;

  return (
    <DocumentLayout sections={article.sections} collection>
      {changed && <div className="notice notice-error" role="alert">페이지가 방금 바뀌었습니다. 내용을 다시 확인한 뒤 삭제하세요.</div>}
      <div className="document-toolbar">
        <Link className="document-path" href={wikiTabUrl(space.key)}>
          <WikiIcon name="book" /><span>{space.name} · LLM Wiki</span>
        </Link>
        {canEdit && (
          <div className="document-actions">
            <Disclosure label="위키 페이지 더보기" trigger={<WikiIcon name="more" />}>
              <Link href={`${documentUrl}/edit`}>편집</Link>
              <Link href={`${documentUrl}/history`}>이력</Link>
              <form action={deleteWikiPageAction.bind(null, space.key, wiki.slug, wiki.version)}>
                <ConfirmSubmitButton message="이 위키 페이지를 휴지통으로 옮길까요? 휴지통에서 복원할 수 있습니다." className="menu-item danger-text">삭제</ConfirmSubmitButton>
              </form>
            </Disclosure>
          </div>
        )}
      </div>
      <header className="collection-heading">
        <h1 className="document-title">{wiki.title}</h1>
        <div className="document-meta-row">
          <p className="document-meta">
            {editorName} · 마지막 수정 <time dateTime={wiki.updatedAt}>{formatKstTime(new Date(wiki.updatedAt))}</time>
            <EditSourceBadge source={meta.updatedSource} label={meta.updatedViaLabel} />
          </p>
          <ArticleToc sections={article.sections} compact />
        </div>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="llm-wiki" canEdit={canEdit} />
      {(changedSources.length > 0 || trashedSources.length > 0) && (
        <div className={styles.alerts}>
          {changedSources.length > 0 && (
            <p className="notice notice-warn" role="status">
              인용한 원문 {changedSources.length}개가 바뀌었고 아직 반영되지 않았습니다:{" "}
              {changedSources.map((source, index) => {
                const label = `${source.title}(v${source.citedVersion} → v${source.currentVersion})`;
                return (
                  <Fragment key={source.slug}>
                    {index > 0 && ", "}
                    {source.trashed ? label : <Link href={changesUrl(source)} prefetch={false}>{label}</Link>}
                  </Fragment>
                );
              })}
            </p>
          )}
          {trashedSources.length > 0 && (
            <p className="notice notice-warn" role="status">인용한 원문 {trashedSources.length}개가 휴지통에 있습니다</p>
          )}
        </div>
      )}
      <WikiArticle html={article.html} />
      {wiki.sources.length > 0 && (
        <section className={styles.below} aria-labelledby="wiki-sources">
          <h2 id="wiki-sources" className="eyebrow">근거 문서 <span className="backlinks__count">{wiki.sources.length}</span></h2>
          <ul className={styles.sources}>
            {wiki.sources.map(source => (
              <li key={source.slug}>
                {/* 휴지통에 있는 원문의 옛 주소는 열리지 않으므로 링크로 두지 않는다 */}
                {source.trashed
                  ? <span>{source.title}</span>
                  : <Link href={`${home}/${encodeURIComponent(source.slug)}/history/${source.citedVersion}`} prefetch={false}>{source.title}</Link>}
                <span className={styles.meta}>v{source.citedVersion}</span>
                {source.citedVersion !== source.currentVersion && (source.trashed
                  ? <span className={styles.stale}>최신 v{source.currentVersion}</span>
                  : <Link className={styles.stale} href={changesUrl(source)} prefetch={false}>최신 v{source.currentVersion}와 비교</Link>)}
                {source.trashed && <span className={styles.meta}>휴지통</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {wiki.linkedFrom.length > 0 && (
        <aside className={styles.below} aria-labelledby="wiki-linked">
          <h2 id="wiki-linked" className="eyebrow">이 페이지를 링크한 위키 페이지 <span className="backlinks__count">{wiki.linkedFrom.length}</span></h2>
          <ul className={styles.sources}>
            {wiki.linkedFrom.map(link => (
              <li key={link.slug}><Link href={wikiTabUrl(space.key, wikiSlugOfPath(link.slug))} title={link.title}>{link.title}</Link></li>
            ))}
          </ul>
        </aside>
      )}
    </DocumentLayout>
  );
}
