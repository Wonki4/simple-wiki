"use client";

import { useState } from "react";
import styles from "./topics.module.css";

// 위키 MCP에 붙여넣을 요청 문장을 복사한다. 복사가 막히면 문장을 보여 줘 직접 복사하게 한다.
export function WikiCopyRequest({ spaceKey, hasWiki, canEdit, empty = false }: {
  spaceKey: string; hasWiki: boolean; canEdit: boolean; empty?: boolean;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  const request = hasWiki
    ? `위키 MCP로 ${spaceKey} 스페이스의 LLM Wiki를 갱신해 줘. get_wiki_status로 반영 안 된 원문과 원문이 바뀐 페이지를 확인하고, 관련 위키 페이지를 고친 뒤 mark_wiki_sources_reviewed로 표시해 줘.`
    : `위키 MCP로 ${spaceKey} 스페이스의 LLM Wiki를 만들어 줘. 작성 규칙 페이지부터 만들고, 문서를 읽어 개요와 주제별 페이지를 써 줘.`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(request);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }

  return (
    <div className={`${styles.copy}${empty ? ` ${styles.emptyCopy}` : ""}`}>
      <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>{hasWiki ? "갱신 요청 복사" : "위키 만들기 요청 복사"}</button>
      <span role="status">
        {status === "copied" && (canEdit ? "요청을 복사했습니다. 위키 MCP 에이전트에 붙여넣으세요." : "요청을 복사했습니다. 스페이스 편집자에게 전달하세요.")}
        {status === "manual" && "아래 요청을 선택해 복사하세요."}
      </span>
      {status === "manual" && <textarea value={request} readOnly aria-label="LLM Wiki 요청" rows={6}
        autoFocus onFocus={event => event.currentTarget.select()} />}
    </div>
  );
}
