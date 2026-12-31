"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { NavigationProgress } from "./NavigationLink";

interface Props {
  q: string;
  from?: string;
  scope: string;
  spaces: { key: string; name: string }[];
}

/** 범위를 고르면 바로 그 범위의 첫 쪽으로 간다. 화면을 새로 열지 않아 고르던 칸의 초점이 남는다. */
export function SearchScope({ q, from, scope, spaces }: Props) {
  const router = useRouter();
  const [chosen, choose] = useOptimistic(scope);
  const [pending, startTransition] = useTransition();

  function change(space: string) {
    const params = new URLSearchParams({ q });
    if (space) params.set("space", space);
    if (from) params.set("from", from);
    startTransition(() => {
      choose(space);
      router.push(`/search?${params}`, { scroll: false });
    });
  }

  return (
    <div className="search-scope">
      <label htmlFor="search-scope">검색 범위</label>
      <select id="search-scope" value={chosen} onChange={event => change(event.target.value)}>
        <option value="">전체 스페이스</option>
        {spaces.map(space => <option key={space.key} value={space.key}>{space.name}</option>)}
      </select>
      {pending && <NavigationProgress />}
    </div>
  );
}
