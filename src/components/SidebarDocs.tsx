"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { NavigationLink as Link } from "./NavigationLink";
import { NavLink } from "@/components/NavLink";
import { buildTree, type TreeNode, type TreePageInput } from "@/lib/page-tree";

interface Props {
  currentKey: string;
  currentName: string;
  pages: TreePageInput[];
  canEdit: boolean;
  canManage: boolean;
}

function TreeItem({
  node,
  currentKey,
  depth,
  collapsed,
  onToggle,
}: {
  node: TreeNode;
  currentKey: string;
  depth: number;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
}) {
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(node.id);
  return (
    <div>
      {/* 토글은 음수 마진으로 들여쓰기 여백에 걸쳐, 문서 텍스트가 스페이스 목록과 같은
          좌측 라인에서 시작한다(자식 없는 행에 자리 예약 없음). */}
      <div className="lnb__row" style={{ paddingLeft: depth * 12 }}>
        {hasChildren && (
          <button
            type="button"
            aria-label={isCollapsed ? "펼치기" : "접기"}
            aria-expanded={!isCollapsed}
            onClick={() => onToggle(node.id)}
            className="lnb__twisty"
          >
            {isCollapsed ? "▸" : "▾"}
          </button>
        )}
        <NavLink href={`/s/${currentKey}/${encodeURIComponent(node.slug)}`} prefix>
          <span className="lnb__name">{node.title}</span>
        </NavLink>
      </div>
      {hasChildren && !isCollapsed && (
        <div>
          {node.children.map((c) => (
            <TreeItem key={c.id} node={c} currentKey={currentKey} depth={depth + 1} collapsed={collapsed} onToggle={onToggle} />
          ))}
        </div>
      )}
    </div>
  );
}

export function SidebarDocs({ currentKey, currentName, pages, canEdit, canManage }: Props) {
  const [q, setQ] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const query = q.trim().toLowerCase();
  const filtered = query ? pages.filter((p) => p.title.toLowerCase().includes(query)) : [];
  const tree = buildTree(pages);
  const pathname = usePathname();
  const list = useRef<HTMLDivElement>(null);
  const currentId = pages.find(({ slug }) => {
    const href = `/s/${currentKey}/${encodeURIComponent(slug)}`;
    return pathname === href || pathname.startsWith(href + "/");
  })?.id;

  // 지금 보는 문서가 목록에서 가려져 있으면 가운데로 옮긴다. 이미 보이면 목록을 움직이지 않는다.
  useEffect(() => {
    const box = list.current!;
    function showCurrent() {
      const row = box.querySelector("[aria-current]")?.getBoundingClientRect();
      const { top, bottom, height } = box.getBoundingClientRect();
      if (!row?.height || (row.top >= top && row.bottom <= bottom)) return;
      box.scrollTop += row.top - top - (height - row.height) / 2;
    }
    showCurrent();
    // 좁은 화면에서는 탐색을 열어야 목록의 자리가 정해진다.
    const nav = box.closest("aside");
    nav?.addEventListener("toggle", showCurrent);
    return () => nav?.removeEventListener("toggle", showCurrent);
  }, [currentId]);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="lnb__docs">
      <div className="lnb__docs-head">
        <p className="lnb__label">{currentName} · 문서</p>
        {/* 문서가 많을 때만 필터 노출 */}
        {pages.length > 8 && (
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="빠른 찾기"
            aria-label="빠른 찾기"
            className="lnb__filter"
          />
        )}
      </div>

      <div ref={list} className="lnb__docs-list">
        <div className="lnb__list">
          {/* 필터 입력 중에는 플랫 매칭 목록, 비우면 트리 */}
          {query
            ? filtered.map((p) => (
                <NavLink key={p.id} href={`/s/${currentKey}/${encodeURIComponent(p.slug)}`} prefix>
                  <span className="lnb__name">{p.title}</span>
                </NavLink>
              ))
            : tree.map((n) => (
                <TreeItem key={n.id} node={n} currentKey={currentKey} depth={0} collapsed={collapsed} onToggle={toggle} />
              ))}
        </div>
        {pages.length === 0 && <p className="lnb__empty">문서 없음</p>}
        {query !== "" && pages.length > 0 && filtered.length === 0 && (
          <p className="lnb__empty">일치하는 문서 없음</p>
        )}
      </div>

      <div className="lnb__bottom">
        {canEdit && (
          <Link href={`/s/${currentKey}/new`} className="lnb__add">
            + 새 문서
          </Link>
        )}
        {canManage && (
          <Link href={`/s/${currentKey}/settings`} className="lnb__add">
            스페이스 설정
          </Link>
        )}
      </div>
    </div>
  );
}
