import { notFound } from "next/navigation";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { SpaceCollectionNav } from "@/components/SpaceCollectionNav";
import { WikiIcon } from "@/components/WikiIcon";
import { requireSpaceRole } from "@/lib/access";
import { getWikiTopic } from "@/lib/llm-wiki";
import { hasRole } from "@/lib/permissions";
import { TopicArticle } from "./TopicArticle";

export default async function WikiTopicPage({ params }: { params: Promise<{ spaceKey: string; topicKey: string }> }) {
  const { spaceKey, topicKey } = await params;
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

  return (
    <main className="collection">
      <Link className="document-path" href={`${home}/-/llm-wiki`}>
        <WikiIcon name="book" /><span>{space.name} · 주제 목록</span>
      </Link>
      <header className="collection-heading">
        <h1 className="document-title">{topic.title}</h1>
        <p className="document-meta"><time dateTime={topic.updatedAt}>{topic.updatedAt.slice(0, 10)}</time> 갱신</p>
      </header>
      <SpaceCollectionNav spaceKey={space.key} active="llm-wiki" canEdit={hasRole(role, "editor")} />
      <TopicArticle topic={topic} spaceHome={home} />
    </main>
  );
}
