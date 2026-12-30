import { notFound } from "next/navigation";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { WikiArticle } from "@/components/WikiArticle";
import { WikiIcon } from "@/components/WikiIcon";
import { requireSpaceRole } from "@/lib/access";
import { formatKstDay, formatKstTime } from "@/lib/kst";
import { hasRole } from "@/lib/permissions";
import { parseSearchPage, WEB_PAGE_SIZE } from "@/lib/search";
import { wikiTabUrl } from "@/lib/wiki-page-slug";
import { wikiQuery } from "@/lib/wiki-pages-query";
import { countWikiPages, getWikiPage, hasWiki, listWikiPages, recentWikiChanges, wikiStatus } from "@/lib/wiki-pages";
import { renderWikiBody } from "./render";
import { WikiCopyRequest } from "./WikiCopyRequest";
import styles from "./topics.module.css";

const RECENT_COUNT = 10;

export const metadata = { title: "LLM Wiki" };

export default async function WikiPagesTab({ params, searchParams }: {
  params: Promise<{ spaceKey: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { spaceKey } = await params;
  const { space, session, role } = await requireSpaceRole(spaceKey, "viewer");
  const query = await searchParams;
  const q = wikiQuery(typeof query.q === "string" ? query.q : "");
  const page = parseSearchPage(query.page);
  if (!page || (page - 1) * WEB_PAGE_SIZE > 2147483647 || q === null) notFound();
  const canEdit = hasRole(role, "editor");
  const home = `/s/${encodeURIComponent(space.key)}`;
  const wiki = wikiTabUrl(space.key);
  const exists = await hasWiki(space.id);

  function pageHref(n: number) {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    if (n > 1) search.set("page", String(n));
    return search.size ? `${wiki}?${search}` : wiki;
  }

  const header = (rules: string | null) => (
    <>
      <Link className="document-path" href={home}><WikiIcon name="book" /><span>{space.name}</span></Link>
      <header className="collection-heading">
        <div className={styles.titleRow}>
          <h1 className="document-title">LLM Wiki</h1>
          {rules && <Link className={styles.rules} href={`${wiki}/${encodeURIComponent(rules)}`} prefetch={false}>작성 규칙</Link>}
        </div>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="llm-wiki" canEdit={canEdit} />
    </>
  );

  if (!exists) {
    return (
      <main className="collection">
        {header(null)}
        <div className="empty-collection">
          <h2 className={styles.emptyTitle}>아직 만들어진 위키 페이지가 없습니다.</h2>
          <p>위키 MCP에 연결된 에이전트가 문서를 읽고 개요와 주제별 페이지를 만들면 여기에 표시됩니다.</p>
          <WikiCopyRequest spaceKey={space.key} hasWiki={false} canEdit={canEdit} empty />
        </div>
      </main>
    );
  }

  // 검색할 때는 개요·작성 규칙도 결과에 나오도록 뺀 목록을 쓰지 않는다
  const withoutRoles = !q;
  const [{ pages, nextOffset, overview, rules }, total, status, recent] = await Promise.all([
    listWikiPages(space.id, { q, offset: (page - 1) * WEB_PAGE_SIZE, limit: WEB_PAGE_SIZE, withoutRoles }),
    countWikiPages(space.id, { q, withoutRoles }),
    canEdit ? wikiStatus(space.id, { offset: 0, limit: 1 }) : null,
    q ? [] : recentWikiChanges(space.id, RECENT_COUNT),
  ]);
  const overviewPage = !q && page === 1 && overview ? await getWikiPage(space.id, overview) : null;
  const overviewBody = overviewPage ? await renderWikiBody(space, session, overviewPage.slug, overviewPage) : null;
  const notReflected = status?.backlogTotal ?? 0;
  const changedPages = status?.changedPages.length ?? 0;

  return (
    <main className="collection">
      {header(rules)}
      {canEdit && (notReflected > 0 || changedPages > 0) && (
        <div className={styles.status}>
          <p>반영 안 된 원문 {notReflected}개 · 원문이 바뀐 페이지 {changedPages}개</p>
          <WikiCopyRequest spaceKey={space.key} hasWiki canEdit />
        </div>
      )}
      <form action={wiki} method="get" className="attachment-search" role="search" aria-label="LLM Wiki 페이지 검색">
        <input className="input" type="search" name="q" aria-label="페이지 이름 또는 내용" placeholder="페이지 검색" defaultValue={q} maxLength={160} />
        <button className="btn btn-ghost btn-sm">검색</button>
        {q && <Link className="linklike" href={wiki}>전체 보기</Link>}
      </form>
      {overviewBody && <div className={styles.overview}><WikiArticle html={overviewBody.html} /></div>}
      <h2 className="collection-label">{q ? "검색 결과" : "페이지"} {total}</h2>
      {pages.length > 0 ? (
        <ul className={styles.pages}>
          {pages.map(item => (
            <li key={item.slug}>
              <Link href={`${wiki}/${encodeURIComponent(item.slug)}`} aria-label={item.title} prefetch={false}>
                <span>
                  <span className={styles.pageTitle}>{item.title}</span>
                  {item.changedSourceCount > 0 && <span className={styles.changed}>원문 변경</span>}
                </span>
                <time className={styles.meta} dateTime={item.updatedAt}>{formatKstDay(new Date(item.updatedAt))}</time>
                {item.excerpt && <span className={styles.excerpt}>{item.excerpt}</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="empty-collection">{q ? "일치하는 페이지가 없습니다." : page === 1 ? "개요와 작성 규칙 밖의 페이지는 아직 없습니다." : "이 페이지에 표시할 위키 페이지가 없습니다."}</p>}
      {(page > 1 || nextOffset !== null) && (
        <nav className="search-pagination" aria-label="위키 페이지 목록 페이지">
          {page > 1 && <Link rel="prev" href={pageHref(page - 1)}>이전</Link>}
          <span aria-current="page">{page}페이지</span>
          {nextOffset !== null && <Link rel="next" href={pageHref(page + 1)}>다음</Link>}
        </nav>
      )}
      {recent.length > 0 && (
        <section className={styles.section} aria-labelledby="wiki-recent">
          <h2 id="wiki-recent" className="collection-label">최근 변경</h2>
          <ul className={styles.recent}>
            {recent.map(change => (
              <li key={`${change.slug}/${change.version}`}>
                <Link href={`${wiki}/${encodeURIComponent(change.slug)}`} aria-label={`${change.title} v${change.version}`} prefetch={false}>{change.title}</Link>
                <span className={styles.version} aria-hidden="true">v{change.version}</span>
                <span className={styles.meta}>
                  {change.viaLabel ? `${change.viaLabel} · ` : ""}{change.authorName ?? "알 수 없음"}
                  {" · "}<time dateTime={change.createdAt}>{formatKstTime(new Date(change.createdAt))}</time>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
