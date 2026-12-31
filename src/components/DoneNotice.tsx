"use client";

import { useEffect, type ReactNode } from "react";

// 방금 한 일을 알린다. 주소에서 표시를 지워, 주소를 복사해 보내거나 새로고침해도 다시 나오지 않게 한다.
export function DoneNotice({ param, children }: { param: string; children: ReactNode }) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(param)) return;
    url.searchParams.delete(param);
    window.history.replaceState(null, "", url);
  });
  return <p className="notice notice-done" role="status">{children}</p>;
}
