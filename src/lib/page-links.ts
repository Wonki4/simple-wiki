import { setTimeout } from "node:timers/promises";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { linkFields, linkRows } from "./document-links";

// PageLink와 Page의 linkTargets, sectionIds, attachmentRefs는 본문에서 뽑아 적은 색인이다. 원본은 본문 하나이고, 언제든 본문에서 다시 만들 수 있다.

/** 본문의 링크를 PageLink에 새로 적는다. 본문을 바꾸는 트랜잭션에서 부르고, Page.linksVersion도 그 version으로 맞춘다. */
export async function writeLinks(tx: Prisma.TransactionClient, pageId: string, spaceId: string, content: string) {
  await tx.pageLink.deleteMany({ where: { fromPageId: pageId } });
  // 인덱스에 들어가지 않을 만큼 긴 이름은 문서 주소가 될 수 없다. 적으려 하면 저장까지 실패한다.
  const rows = linkRows(content).filter(row => Buffer.byteLength(row.slug) < 2500);
  const keys = [...new Set(rows.flatMap(row => row.space ?? []))];
  const spaces = keys.length ? await tx.space.findMany({ where: { key: { in: keys } }, select: { id: true, key: true } }) : [];
  const spaceIds = new Map(spaces.map(s => [s.key, s.id]));
  const data = rows.flatMap(({ space, slug, address, unlessName }) => {
    const toSpaceId = space === null ? spaceId : spaceIds.get(space);
    return toSpaceId ? [{ fromPageId: pageId, toSpaceId, toSlug: slug, address, unlessName }] : [];
  });
  if (data.length) await tx.pageLink.createMany({ data });
}

/** 링크를 아직 적지 않은 문서. 이 색인보다 먼저 만든 문서와, 배포하는 동안 옛 서버가 저장한 문서다. */
export function linksMissing(): Prisma.PageWhereInput {
  return { OR: [{ linksVersion: null }, { linksVersion: { not: { equals: prisma.page.fields.version } } }] };
}

/** 문서마다 적어 둔 [[대상]], 소제목, 첨부파일. 링크를 아직 적지 않은 문서는 본문에서 뽑는다. */
export async function readLinkFields(where: Prisma.PageWhereInput) {
  const pages = await prisma.page.findMany({
    where: { ...where, deletedAt: null },
    select: {
      id: true, slug: true, title: true, space: { select: { key: true } },
      version: true, linksVersion: true, linkTargets: true, sectionIds: true, attachmentRefs: true,
    },
    orderBy: [{ title: "asc" }, { slug: "asc" }],
  });
  for (const page of pages) {
    if (page.linksVersion === page.version) continue;
    // 한 문서씩 읽는다. 해석하는 사이사이에 서버가 다른 요청을 받는다.
    const current = await prisma.page.findUnique({ where: { id: page.id }, select: { content: true } });
    if (current) Object.assign(page, linkFields(current.content));
  }
  return pages;
}

/** 링크를 아직 적지 않은 문서를 모두 채운다. 서버가 여러 대여도 한 문서는 한 번만 적힌다. */
export async function fillMissingLinks() {
  let after: string | undefined;
  for (;;) {
    const page = await prisma.page.findFirst({
      where: { ...linksMissing(), id: { gt: after } }, orderBy: { id: "asc" },
      select: { id: true, spaceId: true, content: true, version: true },
    });
    if (!page) return;
    after = page.id;
    const started = Date.now();
    try {
      const { linkTargets, sectionIds, attachmentRefs } = linkFields(page.content);
      await prisma.$transaction(async tx => {
        // Prisma의 update는 updatedAt도 바꾼다. 읽은 뒤에 본문이 바뀌었거나 다른 서버가 먼저 적었으면 건너뛴다.
        const marked = await tx.$executeRaw`
          UPDATE "Page" SET "linksVersion" = version, "linkTargets" = ${linkTargets}::text[],
            "sectionIds" = ${sectionIds}::text[], "attachmentRefs" = ${attachmentRefs}::text[]
          WHERE id = ${page.id} AND version = ${page.version} AND "linksVersion" IS DISTINCT FROM version`;
        if (marked) await writeLinks(tx, page.id, page.spaceId, page.content);
      });
    } catch (error) {
      console.error(`[links] 문서 ${page.id}의 링크를 적지 못했습니다. 문서를 열 때 본문에서 찾습니다.`, error);
    }
    // 화면을 여는 요청이 먼저 처리되도록, 적는 데 걸린 만큼 쉰다.
    await setTimeout(Date.now() - started);
  }
}

/** 새로 만든 스페이스의 키로 이미 걸어 둔 링크를 적는다. 본문을 저장할 때는 그 스페이스가 없어 빠졌다. */
export async function fillLinksToNewSpace(key: string) {
  await prisma.$executeRaw`
    UPDATE "Page" SET "linksVersion" = NULL WHERE content LIKE ${`%${key}:%`} OR content LIKE ${`%/${key}/%`}`;
  await fillMissingLinks();
}
