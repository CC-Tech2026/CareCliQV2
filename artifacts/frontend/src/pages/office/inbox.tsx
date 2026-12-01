import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, CalendarClock, ChevronRight, Inbox as InboxIcon, Receipt, UserPlus, type LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Empty, FilterChips, Loading, type Tone, toneColor } from "@/components/office/OfficeKit";
import { listInbox, markInboxAllRead, markInboxRead, type InboxItem } from "@/services/officeService";
import { addDays, dayKey, fmtDate, fmtTime, todayKey } from "./format";

/** Alert links written for other roles' pages, pointed at the office ones. */
function officeLink(url?: string | null): string | null {
  if (!url) return null;
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  if (path.startsWith("/md/onboarding") || path.startsWith("/onboard-participant")) return "/office/onboarding";
  if (path.startsWith("/office")) return path;
  return null;
}

/** What kind of alert this is, from its words: the three the office gets
 *  (practice_admin_alerts.py) and anything else. */
function kindOf(n: InboxItem): { icon: LucideIcon; tone: Tone; label: string } {
  const text = `${n.title} ${n.body ?? ""} ${n.action_url ?? ""}`.toLowerCase();
  if (text.includes("referral") || text.includes("enquiry") || text.includes("onboarding")) return { icon: UserPlus, tone: "purple", label: "Referral" };
  if (text.includes("invoice") || text.includes("claim") || text.includes("billing")) return { icon: Receipt, tone: "red", label: "Billing" };
  if (text.includes("plan") || text.includes("bsp") || text.includes("review")) return { icon: CalendarClock, tone: "amber", label: "Due date" };
  return { icon: Bell, tone: "neutral", label: "Notice" };
}

type InboxFilter = "all" | "unread";

export default function OfficeInboxPage() {
  const { user } = useAuth();
  const tz = user?.timezone;
  const today = todayKey(tz);
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<InboxFilter>("all");
  const inbox = useOrgQuery(["office", "inbox"], { queryFn: listInbox });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("inbox") });
  const readOne = useMutation({ mutationFn: (id: string) => markInboxRead(id), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: markInboxAllRead, onSuccess: refresh });
  const items = inbox.data ?? [];
  const isUnread = (n: InboxItem) => !n.read_at && !n.is_read;
  const unread = items.filter(isUnread).length;
  const shown = filter === "unread" ? items.filter(isUnread) : items;
  const weekAgo = addDays(today, -6);

  const groups: { label: string; list: InboxItem[] }[] = [
    { label: "Today", list: shown.filter((n) => dayKey(n.created_at, tz) === today) },
    {
      label: "This week",
      list: shown.filter((n) => {
        const k = dayKey(n.created_at, tz);
        return k < today && k >= weekAgo;
      }),
    },
    { label: "Earlier", list: shown.filter((n) => dayKey(n.created_at, tz) < weekAgo) },
  ].filter((g) => g.list.length > 0);

  const open = (n: InboxItem) => {
    if (isUnread(n)) readOne.mutate(n.id);
    const link = officeLink(n.action_url);
    if (link) navigate(link);
  };

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Inbox"
        info="Alerts for the office: new referrals, invoice problems, and plan and BSP dates coming up. Open one to go straight to it."
        subtitle={inbox.isLoading ? undefined : unread ? `${unread} unread` : "All read"}
        action={unread > 0 ? <Button variant="outline" loading={readAll.isPending} onClick={() => readAll.mutate()}>Mark all read</Button> : undefined}
      />

      {items.length > 0 && (
        <div className="mb-3">
          <FilterChips<InboxFilter>
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: items.length },
              { value: "unread", label: "Unread", count: unread },
            ]}
          />
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        {inbox.isLoading ? (
          <Loading text="Loading your inbox" />
        ) : inbox.isError ? (
          <Empty title="Your inbox couldn't be loaded" text="Refresh the page to try again." />
        ) : shown.length === 0 ? (
          <Empty
            icon={InboxIcon}
            title={filter === "unread" ? "You're all caught up" : "Nothing here yet"}
            text="New referrals, invoice problems and upcoming plan and BSP dates will show up here."
          />
        ) : (
          groups.map((g, gi) => (
            <section key={g.label} className={gi > 0 ? "border-t" : ""} style={{ borderColor: "var(--cc-border)" }}>
              <h2 className="px-4 pb-1 pt-3 text-[11px] font-black uppercase tracking-[0.14em]" style={{ color: "var(--cc-muted)" }}>
                {g.label}
              </h2>
              <ul className="divide-y divide-[var(--cc-border)]">
                {g.list.map((n) => {
                  const kind = kindOf(n);
                  const Icon = kind.icon;
                  const unreadOne = isUnread(n);
                  const link = officeLink(n.action_url);
                  const when =
                    dayKey(n.created_at, tz) === today
                      ? fmtTime(n.created_at, tz)
                      : `${fmtDate(n.created_at, tz).replace(/ \d{4}$/, "")}, ${fmtTime(n.created_at, tz)}`;
                  return (
                    <li key={n.id}>
                      <button type="button" onClick={() => open(n)} className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--cc-soft)]">
                        <span
                          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                          style={{ background: "var(--cc-soft)", color: toneColor(kind.tone) }}
                          aria-hidden
                        >
                          <Icon size={15} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {unreadOne && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--cc-brand-purple)" }} aria-label="Unread" />}
                            <span className={`text-[13px] ${unreadOne ? "font-bold" : "font-semibold"}`}>{n.title}</span>
                          </div>
                          {n.body && <p className="mt-0.5 line-clamp-2 text-[12.5px]" style={{ color: "var(--cc-muted)" }}>{n.body}</p>}
                          <p className="mt-1 text-[11px] tabular-nums" style={{ color: "var(--cc-muted)" }}>
                            {kind.label} · {when}
                          </p>
                        </div>
                        {link && <ChevronRight size={16} className="mt-2 shrink-0" style={{ color: "var(--cc-muted)" }} aria-hidden />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </OfficeLayout>
  );
}
