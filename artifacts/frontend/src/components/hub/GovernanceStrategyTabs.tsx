import { Link } from "wouter";

const TABS = [
  { id: "hub", label: "Executive Hub", href: "/hub" },
  { id: "performance", label: "Performance review", href: "/md/executive" },
  { id: "planning", label: "Workforce & growth", href: "/md/planning" },
] as const;

/** A shared local navigation row so the three Governance & Strategy pages read as one workspace. */
export function GovernanceStrategyTabs({ active }: { active: (typeof TABS)[number]["id"] }) {
  return (
    <nav aria-label="Governance and strategy" className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-1 [scrollbar-width:thin]">
      {TABS.map((tab) => {
        const selected = tab.id === active;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={selected ? "page" : undefined}
            className={`inline-flex min-h-10 shrink-0 items-center rounded-lg border px-3.5 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-cc-plum ${selected ? "border-cc-border bg-cc-surface text-cc-text shadow-sm" : "border-transparent text-cc-muted hover:border-cc-border hover:bg-cc-surface hover:text-cc-text"}`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
