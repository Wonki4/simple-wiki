"use client";

import { useState } from "react";
import { findInTree, type flattenTree } from "@/lib/page-tree";

export function MoveDocument({ action, targets, currentParentSlug }: {
  action: (form: FormData) => Promise<void>;
  targets: ReturnType<typeof flattenTree>;
  currentParentSlug: string;
}) {
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const found = searching ? findInTree(targets, query) : [];

  return (
    <details className="move" data-parent={currentParentSlug}>
      <summary className="menu-item" aria-label="이동할 위치">
        문서 이동 ▾
      </summary>
      <div className="move__panel">
        {/* 폼 밖에 둔다. 폼 안에서 Enter를 누르면 첫 번째 위치로 옮겨진다. */}
        <input value={query} onChange={event => setQuery(event.target.value)} className="input move__find"
          placeholder="옮길 위치 검색" aria-label="옮길 위치 검색" autoComplete="off" />
        <form action={action} className="move__list">
          {!searching && <>
            <button name="parent" value="" className="move__item" disabled={!currentParentSlug}>
              (최상위)
            </button>
            {targets.map(t => (
              <button key={t.id} name="parent" value={t.slug} className="move__item"
                style={{ paddingLeft: `${0.6 + t.depth * 0.9}rem` }} disabled={t.slug === currentParentSlug}>
                {t.title}
              </button>
            ))}
          </>}
          {found.map(t => (
            <button key={t.id} name="parent" value={t.slug} className="move__item move__item--found"
              disabled={t.slug === currentParentSlug}>
              {t.title} <small>{t.path.join(" › ") || "최상위 문서"}</small>
            </button>
          ))}
          {searching && found.length === 0 && <p className="move__empty">일치하는 문서 없음</p>}
        </form>
      </div>
    </details>
  );
}
