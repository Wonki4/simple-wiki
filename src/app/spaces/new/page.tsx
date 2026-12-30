import { NewSpaceForm } from "@/components/NewSpaceForm";
import { SettingsPage } from "@/components/SettingsPage";
import { WikiShell } from "@/components/WikiShell";
import { redirect } from "next/navigation";
import { listReadableSpaces, requireSession } from "@/lib/access";

export const metadata = { title: "새 스페이스" };

export default async function NewSpacePage() {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const spaces = await listReadableSpaces(session);
  return (
    <WikiShell session={session} spaces={spaces}>
      <SettingsPage section="new-space" title="새 스페이스" isWikiAdmin={session.isWikiAdmin}>
        <NewSpaceForm />
      </SettingsPage>
    </WikiShell>
  );
}
