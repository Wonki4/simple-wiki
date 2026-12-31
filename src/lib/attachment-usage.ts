import { prisma } from "./db";
import { documentUrl } from "./document-links";
import { linksMissing, readLinkFields } from "./page-links";

/** 적어 둔 첨부파일 가운데 이 위키(origin)의 것만 고른다. 상대 주소로 적은 것은 언제나 이 위키의 것이다. */
export function ownAttachmentIds(refs: string[], origin: string) {
  return new Set(refs.flatMap(ref => ["/", `${origin}/`].flatMap(site => ref.startsWith(site) ? ref.slice(site.length) : [])));
}

export async function listAttachmentUsage(space: { id: string; key: string }, filename: string) {
  const files = await prisma.attachment.findMany({
    where: { spaceId: space.id, filename: { contains: filename.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, filename: true, mime: true, createdAt: true, size: true },
  });
  const results = files.map(file => ({ ...file, pages: [] as { slug: string; title: string }[] }));
  if (!results.length) return results;
  const filesById = new Map(results.map(file => [file.id, file]));
  const pages = await readLinkFields({
    spaceId: space.id,
    OR: [{ attachmentRefs: { isEmpty: false } }, { ...linksMissing(), content: { contains: "attachments" } }],
  });
  const { origin } = documentUrl(space.key, "");
  for (const { slug, title, attachmentRefs } of pages) {
    for (const id of ownAttachmentIds(attachmentRefs, origin)) filesById.get(id)?.pages.push({ slug, title });
  }
  return results;
}
