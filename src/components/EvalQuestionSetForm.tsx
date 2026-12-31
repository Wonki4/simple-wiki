"use client";

import { useActionState } from "react";
import { uploadQuestionSetAction, type UploadState } from "@/actions/eval";

export function EvalQuestionSetForm() {
  const [state, formAction, pending] = useActionState<UploadState, FormData>(uploadQuestionSetAction, {});

  return (
    <div className="mt-4 max-w-xl">
      {state.errors && state.errors.length > 0 && (
        <div className="notice notice-error" role="alert">
          <ul className="list-disc space-y-1 pl-5">
            {state.errors.map((error, i) => <li key={i} className="break-words">{error}</li>)}
          </ul>
        </div>
      )}
      {state.done && <div className="notice border border-[var(--border)]" role="status">{state.done}</div>}
      <form action={formAction} className="flex flex-col gap-4">
        <label className="field">
          <span>스페이스 키</span>
          <input name="spaceKey" required autoComplete="off" defaultValue={state.spaceKey ?? ""} className="input" />
        </label>
        <div>
          <label className="field">
            <span>질문 파일</span>
            <input type="file" name="file" required accept=".json,application/json" className="input"
              aria-describedby="eval-upload-help" />
          </label>
          <p id="eval-upload-help" className="settings-help">
            형식은 측정 도구의 질문 파일과 같습니다. 같은 스페이스에 다시 올리면 버전이 하나 오릅니다.
          </p>
        </div>
        <button className="btn btn-ghost self-start" disabled={pending}>올리기</button>
      </form>
    </div>
  );
}
