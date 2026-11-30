"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSpaceRole } from "@/lib/access";
import { validWikiKey } from "@/lib/llm-wiki-input";
import { deleteWikiTopic, WikiTopicConflict } from "@/lib/llm-wiki-write";

export async function deleteTopic(spaceKey: string, topicKey: string, version: number) {
  const { space } = await requireSpaceRole(spaceKey, "editor");
  const key = validWikiKey(topicKey);
  const topics = `/s/${encodeURIComponent(space.key)}/-/llm-wiki`;
  if (!key || !Number.isInteger(version) || version < 1) redirect(topics);
  try {
    await deleteWikiTopic(space.id, key, version);
  } catch (error) {
    if (!(error instanceof WikiTopicConflict)) throw error;
    // The page the reader confirmed on no longer shows what would be removed.
    redirect(`${topics}/${encodeURIComponent(key)}?changed=1`);
  }
  revalidatePath(topics);
  redirect(topics);
}
