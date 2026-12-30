"use client";

import type { ComponentProps } from "react";
import { useFormStatus } from "react-dom";

// 보내는 동안 꺼진다. 두 번 누르면 이미 끝난 일을 한 번 더 해서 성공하고도 오류 화면으로 끝나기 때문이다.
export function SubmitButton(props: ComponentProps<"button">) {
  const { pending } = useFormStatus();
  return <button {...props} disabled={pending || props.disabled} />;
}
