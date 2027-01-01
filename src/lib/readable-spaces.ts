import { cache } from "react";
import type { Prisma, Space, SpacePermission } from "@prisma/client";
import { prisma } from "@/lib/db";
import { effectiveSpaceRole, hasRole, type SessionInfo } from "@/lib/permissions";

export type SpaceWithPermissions = Space & { permissions: SpacePermission[] };

// 검색할 때마다, 화면을 열 때마다 부른다. 모든 스페이스와 모두의 권한을 읽으면 스페이스가 늘수록 DB와 서버가 함께 느려지므로
// 읽을 수 있는 스페이스와 내 권한만 읽는다. 한 화면을 그리는 동안에는 한 번만 읽는다.
export const listReadableSpaces = cache(async (session: SessionInfo): Promise<SpaceWithPermissions[]> => {
  const mine: Prisma.SpacePermissionWhereInput = { OR: [
    { subjectType: "user", subjectRef: session.userId },
    { subjectType: "group", subjectRef: { in: session.groups } },
  ] };
  const spaces = await prisma.space.findMany({
    where: {
      id: session.tokenScope?.spaceId ?? undefined, deletedAt: null,
      ...(session.isWikiAdmin ? {} : { OR: [{ visibility: "organization" }, { permissions: { some: mine } }] }),
    },
    include: { permissions: { where: mine } },
    orderBy: { name: "asc" },
  });
  // 위 조건은 덜 읽으려는 것이다. 읽을 수 있는지는 다른 곳과 같은 판정으로 정한다.
  return spaces.filter(space => hasRole(effectiveSpaceRole(session, space), "viewer"));
});
