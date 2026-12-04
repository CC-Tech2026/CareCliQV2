import { Briefcase, Users } from "lucide-react";

type Audience = "care-team" | "participants";

export function AuthAudienceSwitch({
  active,
  onChange,
}: {
  active: Audience;
  onChange: (audience: Audience) => void;
}) {
  const options: { id: Audience; title: string; detail: string; icon: typeof Briefcase }[] = [
    { id: "care-team", title: "Care team", detail: "Staff and providers", icon: Briefcase },
    { id: "participants", title: "Participant portal", detail: "Participants and families", icon: Users },
  ];

  return (
    <nav aria-label="Choose a sign-in portal" className="relative z-10 grid grid-cols-2 gap-1.5 rounded-[18px] border p-1.5" style={{ borderColor: "var(--cc-border)", background: "var(--cc-soft)" }}>
      {options.map(({ id, title, detail, icon: Icon }) => {
        const selected = active === id;
        return (
          <button
            key={id}
            type="button"
            aria-current={selected ? "page" : undefined}
            onClick={() => onChange(id)}
            className="flex min-h-[58px] items-center gap-2.5 rounded-[13px] px-2.5 py-2 text-left transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--cc-plum)] sm:px-3"
            style={{
              background: selected ? "var(--cc-surface)" : "transparent",
              color: selected ? "var(--cc-text)" : "var(--cc-muted)",
              boxShadow: selected ? "0 1px 3px rgba(20, 18, 40, 0.10)" : undefined,
              border: selected ? "1px solid var(--cc-border)" : "1px solid transparent",
            }}
          >
            <Icon size={18} className="shrink-0" style={{ color: selected ? "var(--cc-plum)" : "var(--cc-muted)" }} />
            <span className="min-w-0">
              <span className="block truncate text-[12px] font-bold sm:text-[13px]">{title}</span>
              <span className="mt-0.5 block truncate text-[10px] leading-tight sm:text-[11px]">{detail}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
