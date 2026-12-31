"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { requireSession, requireSpaceRole } from "@/lib/access";
import { fillLinksToNewSpace } from "@/lib/page-links";
import { purgeSpace, restoreSpace, trashSpace } from "@/lib/space-trash";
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
  if (dup?.deletedAt) {
    return { error: "휴지통에 있는 스페이스가 쓰는 키입니다. 스페이스 휴지통에서 복원하거나 다른 키를 입력하세요.", values };
  }
  if (dup) return { error: "이미 있는 키입니다. 다른 키를 입력하세요.", values };

  await prisma.space.create({ data: values });
  after(() => fillLinksToNewSpace(key));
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

// 스페이스를 휴지통에 넣는다. 데이터는 지우지 않는다.
export async function deleteSpace(spaceKey: string) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  await trashSpace(spaceKey, session.userId);
  revalidatePath("/");
  redirect("/spaces/trash");
}

export async function restoreSpaceFromTrash(id: string) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const key = await restoreSpace(id);
  revalidatePath("/");
  redirect(key ? `/s/${key}` : "/spaces/trash?error=missing");
}

export async function purgeSpaceFromTrash(id: string) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const purged = await purgeSpace(id);
  revalidatePath("/");
  redirect(purged ? "/spaces/trash" : "/spaces/trash?error=missing");
}
