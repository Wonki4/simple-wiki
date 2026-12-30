import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { Space, SpacePermission } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { effectiveSpaceRole, hasRole, type SessionInfo, type SpaceRole } from "@/lib/permissions";

export type SpaceWithPermissions = Space & { permissions: SpacePermission[] };

// 요청 시점의 위키 그룹 멤버십 조회. 세션/토큰의 클레임 스냅샷 대신 이 값으로
// 스페이스 권한을 판정하므로 그룹 변경이 재로그인 없이 즉시 반영된다.
export async function getWikiGroupIds(userId: string): Promise<string[]> {
  const rows = await prisma.wikiGroupMember.findMany({
    where: { userId },
    select: { groupId: true },
  });
  return rows.map((r) => r.groupId);
}

export async function getSessionInfo(): Promise<SessionInfo | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  return {
    userId: session.user.id,
    groups: await getWikiGroupIds(session.user.id),
    isWikiAdmin: session.isWikiAdmin ?? false,
  };
}

export async function requireSession(): Promise<SessionInfo> {
  const session = await getSessionInfo();
  if (!session) {
    if ((await cookies()).get("swk_manual_logout")?.value === "1") redirect("/");
    // 만료 후 재로그인하면 보던 페이지로 돌아오도록 현재 경로(middleware가 넣어 줌)를 넘긴다.
    const path = (await headers()).get("x-pathname") ?? "/";
    redirect(`/login?callbackUrl=${encodeURIComponent(path)}`);
  }
  return session;
}

// 한 화면을 그리는 동안 레이아웃, 탭 이름, 본문이 같은 확인을 되풀이하지 않게 묶는다. 다음 요청에서는 새로 확인한다.
export const requireSpaceRole = cache(async (spaceKey: string, required: SpaceRole) => {
  const session = await requireSession();
  const space = await prisma.space.findUnique({
    where: { key: spaceKey },
    include: { permissions: true },
  });
  if (!space) notFound();
  const role = effectiveSpaceRole(session, space);
  if (!hasRole(role, required)) {
    // 스페이스 자체를 볼 수 없으면 존재를 숨긴다(404). 볼 수는 있는데 역할이 부족하면 403 성격의 /denied.
    if (role === null) notFound();
    redirect("/denied");
  }
  return { session, space, role: role! };
});

export async function listReadableSpaces(session: SessionInfo): Promise<SpaceWithPermissions[]> {
  const spaces = await prisma.space.findMany({
    where: { id: session.tokenScope?.spaceId ?? undefined },
    include: { permissions: true },
    orderBy: { name: "asc" },
  });
  return spaces.filter((s) => hasRole(effectiveSpaceRole(session, s), "viewer"));
}
