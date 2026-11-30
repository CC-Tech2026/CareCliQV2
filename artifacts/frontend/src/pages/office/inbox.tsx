import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { listInbox, markInboxAllRead, markInboxRead, type InboxItem } from "@/services/officeService";
import { fmtDate, fmtTime } from "./format";

/** Alert links written for other roles' pages, pointed at the office ones. */
function officeLink(url?: string | null): string | null {
  if (!url) return null;
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  if (path.startsWith("/md/onboarding") || path.startsWith("/onboard-participant")) return "/office/onboarding";
  if (path.startsWith("/office")) return path;
  return null;
}

export default function OfficeInboxPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const inbox = useOrgQuery(["office", "inbox"], { queryFn: listInbox });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("inbox") });
  const readOne = useMutation({ mutationFn: (id: string) => markInboxRead(id), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: markInboxAllRead, onSuccess: refresh });
  const items = inbox.data ?? [];
  const unread = items.filter((n) => !n.read_at && !n.is_read).length;

  const open = (n: InboxItem) => {
    if (!n.read_at) readOne.mutate(n.id);
    const link = officeLink(n.action_url);
    if (link) window.location.assign(link);
  };

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Inbox"
        subtitle={unread ? `${unread} unread` : "All read"}
        action={unread > 0 ? <Button variant="outline" loading={readAll.isPending} onClick={() => readAll.mutate()}>Mark all read</Button> : undefined}
      />
      <div className="rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        {inbox.isLoading ? (
          <p className="px-4 py-5 text-[13px]" style={{ color: "var(--cc-muted)" }}>Loading…</p>
        ) : items.length === 0 ? (
          <p className="px-4 py-5 text-[13px]" style={{ color: "var(--cc-muted)" }}>
            Nothing yet. New referrals, invoice problems and upcoming plan and BSP dates will show up here.
          </p>
        ) : (
          <ul className="divide-y" style={{ borderColor: "var(--cc-border)" }}>
            {items.map((n) => {
              const isUnread = !n.read_at && !n.is_read;
              return (
                <li key={n.id}>
                  <button type="button" onClick={() => open(n)} className="flex w-full gap-3 px-4 py-3 text-left hover:bg-black/[0.02]">
                    <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: isUnread ? "var(--cc-plum)" : "transparent" }} />
                    <div className="min-w-0 flex-1">
                      <div className={`text-[13px] ${isUnread ? "font-bold" : "font-semibold"}`}>{n.title}</div>
                      {n.body && <p className="mt-0.5 text-[13px]" style={{ color: "var(--cc-muted)" }}>{n.body}</p>}
                    </div>
                    <span className="shrink-0 text-[11px] tabular-nums" style={{ color: "var(--cc-muted)" }}>
                      {fmtDate(n.created_at, user?.timezone).replace(/ \d{4}$/, "")} {fmtTime(n.created_at, user?.timezone)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </OfficeLayout>
  );
}
