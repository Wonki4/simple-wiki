import { prisma } from "./db";
import { wikiPath } from "./wiki-page-slug";

// 문서 쓰기 경로가 LLM Wiki 페이지를 건드리지 않도록 막는다. 위키 페이지면 409 응답, 아니면 null.
export async function rejectWikiPage(spaceId: string, slug: string): Promise<Response | null> {
  const page = await prisma.page.findFirst({
    where: { spaceId, slug, deletedAt: null, kind: "wiki" },
    select: { slug: true },
  });
  if (!page) return null;
  return Response.json({
    error: "LLM Wiki 페이지입니다. 위키 페이지 도구(save_wiki_page, delete_wiki_page)로 고치세요.",
    wikiPage: wikiPath(page.slug),
  }, { status: 409 });
}
