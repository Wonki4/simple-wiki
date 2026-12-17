"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/access";
import { QUESTION_SET_MAX_BYTES } from "@/lib/eval-question-set";
import {
  parseScheduleForm,
  parseSettingsForm,
  saveEvalSettings,
  saveQuestionSet,
  saveSchedule,
} from "@/lib/eval-settings";

const SETTINGS_PATH = "/eval/settings";
const ERRORS_SHOWN = 20;

async function requireWikiAdmin() {
  const session = await requireSession();
  if (!session.isWikiAdmin) redirect("/denied");
  return session;
}

function backWithError(error: string): never {
  redirect(`${SETTINGS_PATH}?error=${encodeURIComponent(error)}`);
}

export async function saveSettingsAction(formData: FormData): Promise<void> {
  await requireWikiAdmin();
  const parsed = parseSettingsForm(formData);
  if (!parsed.ok) backWithError(parsed.error);
  await saveEvalSettings(parsed.value);
  revalidatePath(SETTINGS_PATH);
  redirect(`${SETTINGS_PATH}?saved=1`);
}

export async function saveScheduleAction(spaceId: string, formData: FormData): Promise<void> {
  await requireWikiAdmin();
  const parsed = parseScheduleForm(formData);
  if (!parsed.ok) backWithError(parsed.error);
  if (!(await saveSchedule(spaceId, parsed.value))) backWithError("질문 세트가 올라온 스페이스만 정할 수 있습니다.");
  revalidatePath(SETTINGS_PATH);
  redirect(`${SETTINGS_PATH}?saved=1`);
}

// 거절되면 적었던 스페이스 키를 실어 입력 칸이 비지 않게 한다(파일 칸은 브라우저가 다시 채우지 않는다).
export type UploadState = { errors?: string[]; done?: string; spaceKey?: string };

// 숫자를 읽은 소리의 받침에 맞춘 목적격 조사. 2·4·5·9로 끝나면 "를", 나머지(0으로 끝나는 십·백·천·만 포함)는 "을".
function objectParticle(n: number): string {
  return [2, 4, 5, 9].includes(n % 10) ? "를" : "을";
}

export async function uploadQuestionSetAction(_prev: UploadState, formData: FormData): Promise<UploadState> {
  const session = await requireWikiAdmin();
  const rawKey = formData.get("spaceKey");
  const spaceKey = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!spaceKey) return { errors: ["스페이스 키를 적으세요."] };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { errors: ["질문 파일을 고르세요."], spaceKey };
  if (file.size > QUESTION_SET_MAX_BYTES) return { errors: ["질문 파일이 너무 큽니다(800KB까지)."], spaceKey };

  const result = await saveQuestionSet({ spaceKey, text: await file.text(), byUserId: session.userId });
  if (!result.ok) {
    const { errors } = result;
    return {
      errors: errors.length > ERRORS_SHOWN
        ? [...errors.slice(0, ERRORS_SHOWN), `외 ${errors.length - ERRORS_SHOWN}건`]
        : errors,
      spaceKey,
    };
  }
  revalidatePath(SETTINGS_PATH);
  return {
    done: `${spaceKey} 질문 세트 버전 ${result.version}${objectParticle(result.version)} 올렸습니다(${result.questionCount}문항).`,
  };
}
