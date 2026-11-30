"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSpaceRole } from "@/lib/access";
import { PageConflictError } from "@/lib/page-edits";
import { deleteWikiPage } from "@/lib/wiki-pages-write";
import { wikiTabUrl } from "@/lib/wiki-page-slug";

// path는 탭 주소의 [slug](wiki- 접두사 없는 값). 휴지통으로 옮기며 복원할 수 있다.
export async function deleteWikiPageAction(spaceKey: string, path: string, version: number) {
  const { session, space } = await requireSpaceRole(spaceKey, "editor");
  const list = wikiTabUrl(space.key);
  if (!Number.isInteger(version) || version < 1) redirect(list);
  try {
    await deleteWikiPage(space.id, path, version, session.userId);
  } catch (error) {
    if (!(error instanceof PageConflictError)) throw error;
    // 확인한 뒤 페이지가 바뀌었다. 지워질 내용을 다시 보게 한다.
    redirect(`${list}/${encodeURIComponent(path)}?changed=1`);
  }
  revalidatePath(`/s/${space.key}`, "layout");
  redirect(list);
}
