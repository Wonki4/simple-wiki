import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "../src/lib/db";
import { effectiveSpaceRole, type SessionInfo } from "../src/lib/permissions";
import { listReadableSpaces } from "../src/lib/readable-spaces";

// DB만 쓰는 테스트다. 서버와 로그인이 필요 없다.
test.afterAll(() => prisma.$disconnect());

test("읽을 수 있는 스페이스만, 권한은 내 것만 읽는다", async () => {
  const mark = randomUUID().slice(0, 8);
  const me = `me-${mark}`, team = `team-${mark}`;
  const others = [
    { subjectType: "user" as const, subjectRef: `other-${mark}`, role: "admin" as const },
    { subjectType: "group" as const, subjectRef: `other-team-${mark}`, role: "editor" as const },
    // 사람과 그룹의 id가 같아도 섞이지 않아야 한다.
    { subjectType: "group" as const, subjectRef: me, role: "admin" as const },
    { subjectType: "user" as const, subjectRef: team, role: "admin" as const },
  ];
  const mine = { subjectType: "user" as const, subjectRef: me, role: "viewer" as const };
  const ours = { subjectType: "group" as const, subjectRef: team, role: "editor" as const };
  const spaces = {
    public: { visibility: "organization" as const, permissions: others },
    "public-editor": { visibility: "organization" as const, permissions: [...others, ours] },
    user: { visibility: "restricted" as const, permissions: [...others, mine] },
    group: { visibility: "restricted" as const, permissions: [...others, ours] },
    both: { visibility: "restricted" as const, permissions: [...others, mine, ours] },
    hidden: { visibility: "restricted" as const, permissions: others },
    empty: { visibility: "restricted" as const, permissions: [] },
    trashed: { visibility: "organization" as const, permissions: [mine], deletedAt: new Date() },
  };
  try {
    const ids: Record<string, string> = {};
    for (const [name, { permissions, ...space }] of Object.entries(spaces)) {
      ids[name] = (await prisma.space.create({ data: { ...space, key: `${name}-${mark}`, name, permissions: { create: permissions } } })).id;
    }
    const all = await prisma.space.findMany({ where: { key: { endsWith: mark } }, include: { permissions: true }, orderBy: { name: "asc" } });
    const session: SessionInfo = { userId: me, groups: [team], isWikiAdmin: false };
    const sessions: [string, SessionInfo, string[]][] = [
      ["권한이 있는 사람", session, ["both", "group", "public", "public-editor", "user"]],
      ["그룹이 없는 사람", { ...session, groups: [] }, ["both", "public", "public-editor", "user"]],
      ["처음 온 사람", { userId: `new-${mark}`, groups: [], isWikiAdmin: false }, ["public", "public-editor"]],
      ["전역 관리자", { ...session, isWikiAdmin: true }, ["both", "empty", "group", "hidden", "public", "public-editor", "user"]],
      ["한 스페이스만 쓰는 토큰", { ...session, tokenScope: { readOnly: true, spaceId: ids.group } }, ["group"]],
      ["읽을 수 없는 스페이스로 좁힌 토큰", { ...session, tokenScope: { readOnly: false, spaceId: ids.hidden } }, []],
    ];
    for (const [who, actor, expected] of sessions) {
      const found = (await listReadableSpaces(actor)).filter(s => s.key.endsWith(mark));
      expect(found.map(s => s.name).sort(), who).toEqual(expected);
      // 권한을 모두 읽고 판정한 역할과 같다.
      for (const space of found) expect(effectiveSpaceRole(actor, space), `${who} ${space.name}`).toBe(effectiveSpaceRole(actor, all.find(s => s.id === space.id)!));
      const refs = found.flatMap(s => s.permissions.map(p => `${p.subjectType}:${p.subjectRef}`));
      expect(refs.filter(ref => ref !== `user:${actor.userId}` && !actor.groups.some(g => ref === `group:${g}`)), `${who}: 남의 권한`).toEqual([]);
    }
  } finally {
    await prisma.space.deleteMany({ where: { key: { endsWith: mark } } });
  }
});
