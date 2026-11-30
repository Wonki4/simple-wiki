import { notFound } from "next/navigation";
import { deleteTopic } from "@/actions/llm-wiki";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import { Disclosure } from "@/components/Disclosure";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { WikiIcon } from "@/components/WikiIcon";
import { requireSpaceRole } from "@/lib/access";
import { getWikiTopic } from "@/lib/llm-wiki";
import { hasRole } from "@/lib/permissions";
import { TopicArticle } from "./TopicArticle";

export default async function WikiTopicPage({ params, searchParams }: {
  params: Promise<{ spaceKey: string; topicKey: string }>;
  searchParams: Promise<{ changed?: string }>;
}) {
  const { spaceKey, topicKey } = await params;
  const { changed } = await searchParams;
  const { space, role } = await requireSpaceRole(spaceKey, "viewer");
  let key: string;
  try {
    key = decodeURIComponent(topicKey);
  } catch {
    notFound();
  }
  const topic = await getWikiTopic(space.id, key);
  if (!topic) notFound();
  const home = `/s/${encodeURIComponent(space.key)}`;
  const canEdit = hasRole(role, "editor");

  return (
    <main className="collection">
      {changed && <div className="notice notice-warn" role="alert">주제가 방금 바뀌었습니다. 내용을 다시 확인한 뒤 삭제하세요.</div>}
      <div className="document-toolbar">
        <Link className="document-path" href={`${home}/-/llm-wiki`}>
          <WikiIcon name="book" /><span>{space.name} · 주제 목록</span>
        </Link>
        {canEdit && (
          <div className="document-actions">
            <Disclosure label="주제 더보기" trigger={<WikiIcon name="more" />}>
              <form action={deleteTopic.bind(null, space.key, topic.key, topic.version)}>
                <ConfirmSubmitButton
                  message={`'${topic.title}' 주제와 그 항목·본문을 삭제할까요? 되돌릴 수 없습니다. 원문 문서는 그대로 남습니다.`}
                  className="menu-item danger-text"
                >주제 삭제</ConfirmSubmitButton>
              </form>
            </Disclosure>
          </div>
        )}
      </div>
      <header className="collection-heading">
        <h1 className="document-title">{topic.title}</h1>
        <p className="document-meta"><time dateTime={topic.updatedAt}>{topic.updatedAt.slice(0, 10)}</time> 갱신</p>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="llm-wiki" canEdit={canEdit} />
      <TopicArticle topic={topic} spaceHome={home} />
    </main>
  );
}
