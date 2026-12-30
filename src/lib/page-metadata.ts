import type { Metadata } from "next";
import { requireSpaceRole } from "./access";
import { prisma } from "./db";

/** 브라우저 탭 이름. 화면과 같은 권한 확인을 거치므로 읽을 수 없는 문서의 이름은 나가지 않는다. rawSlug는 주소에 적힌 그대로다. */
export async function documentMetadata(spaceKey: string, rawSlug: string, name = (title: string) => title): Promise<Metadata> {
  const { space } = await requireSpaceRole(spaceKey, "viewer");
  let slug = rawSlug;
  try { slug = decodeURIComponent(rawSlug); } catch { /* 잘못된 주소는 화면이 처리한다. */ }
  const page = await prisma.page.findUnique({
    where: { deletedAt: null, spaceId_slug: { spaceId: space.id, slug } },
    select: { title: true },
  });
  // Next의 title 틀은 이름 속 "$&", "$$"를 치환 기호로 읽어 글자를 바꾼다. 그래서 다 만든 이름을 준다.
  return { title: { absolute: `${page ? name(page.title) : "없는 문서"} · ${space.name}` } };
}
