"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireSession, requireSpaceRole } from "@/lib/access";
import { storage } from "@/lib/storage";
import type { PermissionActionState } from "@/lib/permission-subjects";
import type { SpaceVisibility } from "@/lib/permissions";

const SPACE_KEY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

type NewSpaceState = {
  error?: string;
  values?: { key: string; name: string; description: string; visibility: SpaceVisibility };
};

export async function createSpace(_previous: NewSpaceState, formData: FormData): Promise<NewSpaceState> {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");

  const key = String(formData.get("key") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const visibility = formData.get("visibility") === "restricted" ? "restricted" : "organization";
  const values = { key, name, description, visibility } as const;

  if (!SPACE_KEY_RE.test(key)) {
    return { error: "키는 소문자, 숫자, 하이픈으로 2~32자여야 합니다. 첫 글자는 소문자나 숫자로 쓰세요.", values };
  }
  if (!name) return { error: "이름을 입력하세요.", values };
  const dup = await prisma.space.findUnique({ where: { key } });
  if (dup) return { error: "이미 있는 키입니다. 다른 키를 입력하세요.", values };

  await prisma.space.create({ data: values });
  revalidatePath("/");
  redirect(`/s/${key}`);
}

export async function updateSpaceVisibility(spaceKey: string, formData: FormData) {
  const { space } = await requireSpaceRole(spaceKey, "admin");
  const visibility = formData.get("visibility") === "restricted" ? "restricted" : "organization";
  await prisma.space.update({ where: { id: space.id }, data: { visibility } });
  revalidatePath(`/s/${spaceKey}`, "layout");
  revalidatePath("/");
}

export async function addSpacePermission(spaceKey: string, _previous: PermissionActionState, formData: FormData): Promise<PermissionActionState> {
  const { space } = await requireSpaceRole(spaceKey, "admin");
  const subjectType = formData.get("subjectType");
  const subjectRef = String(formData.get("subjectRef") ?? "");
  const role = formData.get("role");
  if ((subjectType !== "user" && subjectType !== "group") || !subjectRef) {
    return { error: "검색 결과에서 사용자 또는 그룹을 선택하세요." };
  }
  if (role !== "viewer" && role !== "editor" && role !== "admin") {
    return { error: "올바른 역할을 선택하세요." };
  }
  const subject = subjectType === "group"
    ? await prisma.wikiGroup.findUnique({ where: { id: subjectRef }, select: { id: true } })
    : await prisma.user.findUnique({ where: { id: subjectRef }, select: { id: true } });
  if (!subject) {
    return { error: "선택한 대상이 더 이상 존재하지 않습니다. 다시 검색해 선택하세요." };
  }

  await prisma.spacePermission.upsert({
    where: { spaceId_subjectType_subjectRef: { spaceId: space.id, subjectType, subjectRef } },
    update: { role },
    create: { spaceId: space.id, subjectType, subjectRef, role },
  });
  revalidatePath(`/s/${spaceKey}/settings`);
  return { success: "권한을 저장했습니다." };
}

export async function removeSpacePermission(spaceKey: string, permissionId: string) {
  const { space } = await requireSpaceRole(spaceKey, "admin");
  await prisma.spacePermission.deleteMany({ where: { id: permissionId, spaceId: space.id } });
  revalidatePath(`/s/${spaceKey}/settings`);
}

export async function deleteSpace(spaceKey: string) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const space = await prisma.space.findUnique({ where: { key: spaceKey } });
  if (!space) redirect("/");
  // Page/PageRevision/PageLink/SpacePermission/Attachment 레코드는 onDelete: Cascade로 함께 삭제된다.
  try {
    await prisma.space.delete({ where: { id: space.id } });
  } catch (e) {
    // 동시 이중 삭제(P2025)면 이미 삭제된 것 — 구 deleteMany처럼 멱등하게 계속 진행
    if ((e as { code?: string }).code !== "P2025") throw e;
  }
  // 스토리지 오브젝트 정리는 베스트에포트 — 실패해도 스페이스 삭제는 유지한다.
  // 고아 오브젝트는 무해(키 유일·재사용 없음)하지만 반쯤 롤백된 삭제가 더 나쁘다.
  try {
    await storage.deletePrefix(space.id);
  } catch (e) {
    console.error(`[storage] 스페이스 ${spaceKey}(${space.id}) 첨부 정리 실패:`, e);
  }
  revalidatePath("/");
  redirect("/");
}
