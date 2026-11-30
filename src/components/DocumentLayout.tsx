import type { ReactNode } from "react";
import type { Section } from "@/lib/reading-markup";
import { ArticleToc } from "@/components/ArticleToc";

// collection: 목록 화면과 같은 머리(경로 줄·제목 위치)를 쓰는 화면(LLM Wiki 페이지)
export function DocumentLayout({ sections, children, collection = false }: { sections: Section[]; children: ReactNode; collection?: boolean }) {
  const hasToc = sections.length > 1;
  return (
    <main className={`document${collection ? " collection" : ""}${hasToc ? " document--with-toc" : ""}`}>
      <div className="document-body">{children}</div>
      {hasToc && <aside className="document-toc"><ArticleToc sections={sections} /></aside>}
    </main>
  );
}
