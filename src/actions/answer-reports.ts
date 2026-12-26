"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSpaceRole } from "@/lib/access";
import { clearReport, handleReport, type ReportOutcome } from "@/lib/answer-report-handle";
import { visibleReportWhere } from "@/lib/answer-report-read";

function back(spaceKey: string, outcome: ReportOutcome, done: string): never {
  const path = `/s/${spaceKey}/-/answer-reports`;
  revalidatePath(path);
  redirect(`${path}?notice=${outcome === "ok" ? done : outcome}`);
}

export async function handleReportAction(spaceKey: string, id: string): Promise<void> {
  const { session, space } = await requireSpaceRole(spaceKey, "editor");
  const where = await visibleReportWhere(session, space.id);
  back(space.key, await handleReport(where, id, session.userId, new Date()), "handled");
}

export async function clearReportAction(spaceKey: string, id: string): Promise<void> {
  const { session, space } = await requireSpaceRole(spaceKey, "admin");
  const where = await visibleReportWhere(session, space.id);
  back(space.key, await clearReport(where, id, session.userId, new Date()), "cleared");
}
