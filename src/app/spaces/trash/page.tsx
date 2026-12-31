import { redirect } from "next/navigation";
import { purgeSpaceFromTrash, restoreSpaceFromTrash } from "@/actions/spaces";
import { ConfirmSubmitButton } from "@/components/ConfirmSubmitButton";
import { SettingsPage } from "@/components/SettingsPage";
import { SubmitButton } from "@/components/SubmitButton";
import { WikiShell } from "@/components/WikiShell";
import { listReadableSpaces, requireSession } from "@/lib/access";
import { formatKstTime } from "@/lib/kst";
import { listSpaceTrash } from "@/lib/space-trash";

export const metadata = { title: "스페이스 휴지통" };

export default async function SpaceTrashPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  const { error } = await searchParams;
  const [spaces, trashed] = await Promise.all([listReadableSpaces(session), listSpaceTrash()]);
  return (
    <WikiShell session={session} spaces={spaces}>
      <SettingsPage section="space-trash" title="스페이스 휴지통" isWikiAdmin={session.isWikiAdmin}
        description="복원하면 문서, 이력, 권한, 첨부파일이 삭제하기 전 그대로 돌아옵니다.">
        {error === "missing" && <p className="notice notice-error" role="alert">이미 복원했거나 휴지통에 없는 스페이스입니다.</p>}
        {trashed.length === 0 && <p className="muted">휴지통이 비어 있습니다.</p>}
        <ul className="trash-list">
          {trashed.map(space => (
            <li key={space.id}>
              <div><strong>{space.name}</strong> <span className="meta">/{space.key}</span></div>
              <p className="meta">문서 {space.documentCount}개 · 삭제한 사람 {space.deletedBy} · <time dateTime={space.deletedAt.toISOString()}>{formatKstTime(space.deletedAt)}</time></p>
              <div className="flex gap-2">
                <form action={restoreSpaceFromTrash.bind(null, space.id)}>
                  <SubmitButton aria-label={`${space.name} 복원`} className="btn btn-ghost btn-sm">복원</SubmitButton>
                </form>
                <form action={purgeSpaceFromTrash.bind(null, space.id)}>
                  <ConfirmSubmitButton
                    aria-label={`${space.name} 완전히 삭제`}
                    message={`"${space.name}" 스페이스를 완전히 삭제할까요? 문서 ${space.documentCount}개와 이력, 첨부파일이 모두 사라지고 되돌릴 수 없습니다.`}
                    className="btn btn-danger btn-sm"
                  >
                    완전히 삭제
                  </ConfirmSubmitButton>
                </form>
              </div>
            </li>
          ))}
        </ul>
      </SettingsPage>
    </WikiShell>
  );
}
