"use client";

import { useActionState } from "react";
import { createSpace } from "@/actions/spaces";
import { SpaceVisibilityField } from "./SpaceVisibilityField";

export function NewSpaceForm() {
  const [{ error, values }, action, pending] = useActionState(createSpace, {});

  // React가 액션이 끝난 폼을 기본값으로 되돌리므로, 실패하면 입력했던 값을 기본값으로 준다.
  return (
    <form action={action} className="settings-space-form">
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      <label className="field">
        <span>키 (URL용, 소문자/숫자/하이픈)</span>
        <input name="key" required pattern="[a-z0-9][a-z0-9\-]{1,31}" title="소문자, 숫자, 하이픈으로 2~32자" className="input"
          style={{ fontFamily: "var(--font-mono)" }} defaultValue={values?.key} />
      </label>
      <label className="field">
        <span>이름</span>
        <input name="name" required className="input" defaultValue={values?.name} />
      </label>
      <label className="field">
        <span>설명</span>
        <input name="description" className="input" defaultValue={values?.description} />
      </label>
      <SpaceVisibilityField defaultValue={values?.visibility ?? "organization"} />
      <div>
        <button disabled={pending} className="btn btn-primary">만들기</button>
      </div>
    </form>
  );
}
