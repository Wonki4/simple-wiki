import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { OAuthClaims } from "@/lib/oauth-token";

// 권한 부여 대상 검색: 이메일 정확 일치 우선, 없으면 Keycloak 로그인 아이디(username).
// username은 unique라 모호성이 없다. 컬럼 도입 전 로그인한 사용자는 다음 로그인까지 username이 null이다.
export async function findUserByEmailOrUsername(value: string) {
  return (
    (await prisma.user.findFirst({ where: { email: value }, orderBy: { createdAt: "desc" } })) ??
    (await prisma.user.findUnique({ where: { username: value } }))
  );
}

// 재생성된 Keycloak 계정(sub는 바뀌고 username은 동일) 등으로 다른 행이
// username을 점유하고 있으면 upsert/create가 P2002로 실패한다 — 선점 해제.
export async function releaseUsername(username: string, ownerId: string): Promise<void> {
  await prisma.user.updateMany({
    where: { username, NOT: { id: ownerId } },
    data: { username: null },
  });
}

// OAuth 토큰의 사용자를 보장한다. 웹 로그인 없이 MCP만 쓴 사용자도 편집 기록(authorId FK)이 남도록
// 첫 요청에서 만든다. 이미 있으면 그대로 반환 — 프로필·관리자 스냅샷은 웹 로그인 때만 갱신한다.
export async function ensureOAuthUser(c: OAuthClaims): Promise<{ id: string; isWikiAdmin: boolean }> {
  const select = { id: true, isWikiAdmin: true } as const;
  const found = await prisma.user.findUnique({ where: { id: c.sub }, select });
  if (found) return found;
  if (c.preferredUsername) await releaseUsername(c.preferredUsername, c.sub);
  try {
    return await prisma.user.create({
      data: {
        id: c.sub,
        email: c.email ?? "",
        name: c.name ?? c.preferredUsername ?? "",
        username: c.preferredUsername ?? null,
        isWikiAdmin: false,
      },
      select,
    });
  } catch (e) {
    // 병렬 첫 요청 경합: 다른 요청이 먼저 만들었으면 그 행을 쓴다.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await prisma.user.findUnique({ where: { id: c.sub }, select });
      if (again) return again;
    }
    throw e;
  }
}
