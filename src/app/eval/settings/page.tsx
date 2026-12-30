import { redirect } from "next/navigation";
import { EvalSettings } from "@/components/EvalSettings";
import { SettingsPage } from "@/components/SettingsPage";
import { WikiShell } from "@/components/WikiShell";
import { listReadableSpaces, requireSession } from "@/lib/access";
import { getEvalOverview } from "@/lib/eval-overview";
import { getEvalSettings, listSchedules } from "@/lib/eval-settings";
import { evalTimeZone } from "@/lib/eval-time";

type Params = Partial<Record<"error" | "saved", string | string[]>>;
function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export const metadata = { title: "답변 측정 설정" };

export default async function EvalSettingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const params = await searchParams;
  const [readable, settings, schedules, overview] = await Promise.all([
    listReadableSpaces(session),
    getEvalSettings(),
    listSchedules(),
    getEvalOverview(new Date()),
  ]);

  return (
    <WikiShell session={session} spaces={readable}>
      <SettingsPage section="eval" title="답변 측정" isWikiAdmin={session.isWikiAdmin}
        description="LLM이 위키로 얼마나 정확히 답하는지 잰 기록입니다.">
        <EvalSettings settings={settings} schedules={schedules} overview={overview} timeZone={evalTimeZone()}
          error={first(params.error) || null} saved={first(params.saved) === "1"} />
      </SettingsPage>
    </WikiShell>
  );
}
