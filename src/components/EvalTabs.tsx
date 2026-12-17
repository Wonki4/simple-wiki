import Link from "next/link";

const tabs = [
  { id: "history", href: "/eval", label: "실행 이력" },
  { id: "settings", href: "/eval/settings", label: "실행 설정" },
] as const;

export function EvalTabs({ current }: { current: "history" | "settings" }) {
  return (
    <nav className="tabs" aria-label="답변 측정">
      {tabs.map((tab) => (
        <Link key={tab.id} href={tab.href} className={tab.id === current ? "tab tab--active" : "tab"}
          aria-current={tab.id === current ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
