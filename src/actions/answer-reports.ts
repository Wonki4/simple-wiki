"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSpaceRole } from "@/lib/access";
import { clearReport, handleReport, type ReportOutcome } from "@/lib/answer-report-handle";
import { visibleReportWhere } from "@/lib/answer-report-read";

// 액션의 인자는 브라우저가 보내므로 형을 믿지 않는다.
function isId(id: unknown): id is string {
  return typeof id === "string";
}

function back(spaceKey: string, outcome: ReportOutcome, done: string): never {
  const path = `/s/${spaceKey}/-/answer-reports`;
  revalidatePath(path);
  redirect(`${path}?notice=${outcome === "ok" ? done : outcome}`);
}

export async function handleReportAction(spaceKey: string, id: string): Promise<void> {
  const { session, space } = await requireSpaceRole(spaceKey, "editor");
  const where = await visibleReportWhere(session, space.id);
  back(space.key, isId(id) ? await handleReport(where, id, session.userId, new Date()) : "gone", "handled");
}

export async function clearReportAction(spaceKey: string, id: string): Promise<void> {
  const { session, space } = await requireSpaceRole(spaceKey, "admin");
  const where = await visibleReportWhere(session, space.id);
  back(space.key, isId(id) ? await clearReport(where, id, session.userId, new Date()) : "gone", "cleared");
}
