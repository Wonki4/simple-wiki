import { redirect } from "next/navigation";
import { EvalHistory } from "@/components/EvalHistory";
import { SettingsPage } from "@/components/SettingsPage";
import { WikiShell } from "@/components/WikiShell";
import { listReadableSpaces, requireSession } from "@/lib/access";
import { getRunDetail, latestByModel, listEvalSpaces, listRuns } from "@/lib/eval-history";
import { getEvalSettings } from "@/lib/eval-settings";
import { evalTimeZone } from "@/lib/eval-time";
import { parseSearchPage } from "@/lib/search";

type Params = Partial<Record<"space" | "model" | "page" | "run", string | string[]>>;
function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export const metadata = { title: "답변 측정" };

export default async function EvalPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const params = await searchParams;
  const [readable, evalSpaces] = await Promise.all([listReadableSpaces(session), listEvalSpaces()]);

  const now = new Date();
  const runId = first(params.run) || null;
  const [detail, settings] = await Promise.all([runId ? getRunDetail(runId, now) : null, getEvalSettings()]);
  const space =
    (detail && evalSpaces.find((s) => s.id === detail.spaceId)) ||
    evalSpaces.find((s) => s.key === first(params.space)) ||
    evalSpaces[0] ||
    null;

  const model = first(params.model) || null;
  const page = parseSearchPage(first(params.page)) ?? 1;
  const [scores, list] = space
    ? await Promise.all([latestByModel(space.id), listRuns({ spaceId: space.id, model, page })])
    : [[], { runs: [], page: 1, totalPages: 1, models: [] }];

  return (
    <WikiShell session={session} spaces={readable}>
      <SettingsPage section="eval" title="답변 측정" isWikiAdmin={session.isWikiAdmin}
        description="LLM이 위키로 얼마나 정확히 답하는지 잰 기록입니다.">
        <EvalHistory spaces={evalSpaces} space={space} scores={scores} list={list} model={model}
          detail={space ? detail : null} missingRun={Boolean(runId) && !detail}
          activeModels={settings.models} now={now} timeZone={evalTimeZone()} />
      </SettingsPage>
    </WikiShell>
  );
}
