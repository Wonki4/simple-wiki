import { prisma } from "./db";
import { storage } from "./storage";

// 휴지통에 넣는다. 문서, 이력, 권한, 첨부는 그대로 둔다. 이미 휴지통에 있거나 없는 스페이스면 false.
export async function trashSpace(key: string, userId: string): Promise<boolean> {
  const { count } = await prisma.space.updateMany({
    where: { key, deletedAt: null }, data: { deletedAt: new Date(), deletedById: userId },
  });
  return count > 0;
}

export async function listSpaceTrash() {
  const spaces = await prisma.space.findMany({
    where: { deletedAt: { not: null } },
    orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
    select: {
      id: true, key: true, name: true, deletedAt: true, deletedById: true,
      _count: { select: { pages: { where: { kind: "document", deletedAt: null } } } },
    },
  });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(spaces.flatMap(s => s.deletedById ? [s.deletedById] : []))] } },
    select: { id: true, name: true },
  });
  const names = new Map(users.map(user => [user.id, user.name]));
  return spaces.map(space => ({
    id: space.id, key: space.key, name: space.name, deletedAt: space.deletedAt!,
    deletedBy: names.get(space.deletedById!) || "알 수 없음", documentCount: space._count.pages,
  }));
}

// 복원한 스페이스의 key. 휴지통에 없으면 null.
export async function restoreSpace(id: string): Promise<string | null> {
  const [space] = await prisma.space.updateManyAndReturn({
    where: { id, deletedAt: { not: null } }, data: { deletedAt: null, deletedById: null }, select: { key: true },
  });
  return space?.key ?? null;
}

// 휴지통에 있는 스페이스만 지운다. 그 사이에 복원했으면 DB도 첨부도 건드리지 않고 false.
export async function purgeSpace(id: string): Promise<boolean> {
  // Page/PageRevision/PageLink/SpacePermission/Attachment 레코드는 onDelete: Cascade로 함께 삭제된다.
  const { count } = await prisma.space.deleteMany({ where: { id, deletedAt: { not: null } } });
  if (count === 0) return false;
  // 스토리지 오브젝트 정리는 베스트에포트 — 실패해도 스페이스 삭제는 유지한다.
  // 고아 오브젝트는 무해(키 유일·재사용 없음)하지만 반쯤 롤백된 삭제가 더 나쁘다.
  try {
    await storage.deletePrefix(id);
  } catch (e) {
    console.error(`[storage] 스페이스 ${id} 첨부 정리 실패:`, e);
  }
  return true;
}
