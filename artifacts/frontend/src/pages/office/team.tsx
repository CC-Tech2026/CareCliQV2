/**
 * The practice coordinator's Team page: who's in the practice (read only),
 * pending invitations, and inviting practitioners and office staff
 * (decided 2026-12-02). Changing roles or removing people stays with the
 * director. Backend: invitations.py (roles_user_can_invite).
 */
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, MailPlus, Search, UserPlus, Users, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { useReAuth } from "@/hooks/useReAuth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import { Avatar, Chip, Empty, Loading, Panel, Rows } from "@/components/office/OfficeKit";
import { jsonFetch } from "@/services/http";
import { fmtDate } from "./format";

type Member = {
  id: string;
  user_id: string;
  role: string;
  full_name?: string;
  email?: string;
  sees_clients?: boolean | null;
  discipline?: string | null;
  extra_roles?: string[];
};
type Invite = { id: string; email: string; role: string; created_at: string; expires_at: string; accepted_at?: string | null };

type RequireReAuth = <R>(a: () => Promise<R>) => Promise<R | undefined>;

/** What a practice coordinator can invite (the server decides; this only labels it). */
const INVITABLE = ["support_coordinator", "practice_admin"] as const;

function useRoleNames() {
  const { user } = useAuth();
  return (role: string) =>
    ({
      managing_director: "Managing director",
      support_coordinator: "Practitioner (support coordinator)",
      practice_admin: user?.role_label || "Practice coordinator",
      support_worker: "Support worker",
    })[role] ?? role.replace(/_/g, " ");
}

/** Runs an action behind the password re-check and hands back its error,
 *  which the re-check would otherwise swallow. */
async function withRecheck<T>(requireReAuth: RequireReAuth, action: () => Promise<T>) {
  let failure: unknown = null;
  const value = await requireReAuth(async () => {
    try {
      return await action();
    } catch (e) {
      failure = e;
      return undefined;
    }
  });
  if (failure) throw failure;
  return value;
}

/** The password check comes from the page: its box has to sit beside the
 *  side panel, not inside it, or it opens behind the panel. */
function InvitePanel({ onDone, requireReAuth }: { onDone: () => void; requireReAuth: RequireReAuth }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const nameOf = useRoleNames();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<(typeof INVITABLE)[number]>("support_coordinator");
  const [sent, setSent] = useState<{ email: string; short_code?: string } | null>(null);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const send = useMutation({
    mutationFn: () =>
      withRecheck(requireReAuth, () =>
        jsonFetch<{ email: string; short_code?: string }>("/api/invitations/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim(), role }),
        }),
      ),
    onSuccess: (result) => {
      if (!result) return; // password check cancelled
      setSent(result);
      void qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("office-team") });
    },
    onError: (e: Error) => toast({ title: "Not sent", description: e.message, variant: "destructive" }),
  });

  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
      <SheetHeader>
        <SheetTitle>Invite someone</SheetTitle>
        <SheetDescription>They get an email to set up their account. Support workers and directors are invited by your director.</SheetDescription>
      </SheetHeader>
      {sent ? (
        <div className="mt-6 space-y-4">
          <div className="rounded-xl p-4" style={{ background: "var(--cc-status-success-bg)", color: "var(--cc-status-success)" }} role="status">
            <p className="text-[13px] font-semibold">Invitation sent to {sent.email}</p>
            {sent.short_code && (
              <p className="mt-1 text-[12.5px]">
                In the CareCliQ app they can use this join code instead: <span className="font-mono font-bold tracking-wider">{sent.short_code}</span>
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Button onClick={() => { setSent(null); setEmail(""); }}>Invite someone else</Button>
            <Button variant="ghost" onClick={onDone}>Done</Button>
          </div>
        </div>
      ) : (
        <form
          className="mt-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) send.mutate();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="team-invite-email">Email</Label>
            <Input id="team-invite-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[13px] font-medium">Role</legend>
            {INVITABLE.map((r) => (
              <label
                key={r}
                htmlFor={`invite-role-${r}`}
                className="flex cursor-pointer items-start gap-3 rounded-xl border p-3"
                style={{ borderColor: role === r ? "var(--cc-brand-purple)" : "var(--cc-border)", background: role === r ? "var(--cc-brand-purple-soft)" : undefined }}
              >
                <input id={`invite-role-${r}`} type="radio" name="invite-role" className="mt-1 accent-[var(--cc-navy,#1E2A4A)]" checked={role === r} onChange={() => setRole(r)} />
                <span>
                  <span className="block text-[13px] font-semibold">{nameOf(r)}</span>
                  <span className="block text-[12px]" style={{ color: "var(--cc-muted)" }}>
                    {r === "support_coordinator"
                      ? "Sees clients: their own caseload, session notes and appointments."
                      : "Office work like yours: referrals, bookings and billing details. No clinical records."}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <Button type="submit" className="w-full" disabled={!valid} loading={send.isPending}><MailPlus /> Send invitation</Button>
          <p className="text-[12px]" style={{ color: "var(--cc-muted)" }}>You'll be asked for your password first.</p>
        </form>
      )}
    </SheetContent>
  );
}

export default function OfficeTeamPage() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const nameOf = useRoleNames();
  const { requireReAuth, modal } = useReAuth();
  const [inviting, setInviting] = useState(false);
  const [term, setTerm] = useState("");
  const members = useOrgQuery<Member[]>(["office-team", "members"], { queryFn: () => jsonFetch<Member[]>("/api/invitations/members") });
  const invites = useOrgQuery<Invite[]>(["office-team", "invites"], { queryFn: () => jsonFetch<Invite[]>("/api/invitations/list") });
  const now = Date.now();
  const pending = (invites.data ?? []).filter((i) => !i.accepted_at && Date.parse(i.expires_at) > now);

  const people = useMemo(() => {
    const q = term.trim().toLowerCase();
    return (members.data ?? [])
      .filter((m) => m.role !== "participant")
      .filter((m) => !q || [m.full_name, m.email, m.discipline].some((v) => (v ?? "").toLowerCase().includes(q)))
      .sort((a, b) => (a.full_name || a.email || "").localeCompare(b.full_name || b.email || ""));
  }, [members.data, term]);

  const refresh = () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("office-team") });
  const cancel = useMutation({
    mutationFn: (inv: Invite) =>
      withRecheck(requireReAuth, () => jsonFetch<unknown>(`/api/invitations/revoke/${encodeURIComponent(inv.id)}`, { method: "DELETE" }).then(() => true)),
    onSuccess: (ok, inv) => {
      if (!ok) return;
      toast({ title: `Invitation to ${inv.email} cancelled` });
      void refresh();
    },
    onError: (e: Error) => toast({ title: "Not cancelled", description: e.message, variant: "destructive" }),
  });
  const copyLink = useMutation({
    mutationFn: (inv: Invite) =>
      withRecheck(requireReAuth, () => jsonFetch<{ invite_url: string }>(`/api/invitations/${encodeURIComponent(inv.id)}/link`, { method: "POST" })),
    onSuccess: async (res, inv) => {
      if (!res) return;
      try {
        await navigator.clipboard.writeText(res.invite_url);
        toast({ title: "Sign-up link copied", description: `Send it to ${inv.email} only. Anyone with it can set up that account.` });
      } catch {
        window.prompt("Copy this sign-up link", res.invite_url);
      }
    },
    onError: (e: Error) => toast({ title: "Couldn't get the link", description: e.message, variant: "destructive" }),
  });
  const canManage = (inv: Invite) => (INVITABLE as readonly string[]).includes(inv.role);

  return (
    <OfficeLayout>
      {modal}
      <OfficePageTitle
        title="Team"
        info="Everyone in your practice. You can invite practitioners and other office staff; your director invites support workers and directors, and changes roles."
        subtitle={members.isLoading ? undefined : `${people.length} ${people.length === 1 ? "person" : "people"}${pending.length ? ` · ${pending.length} invited` : ""}`}
        action={<Button onClick={() => setInviting(true)}><UserPlus /> Invite someone</Button>}
      />

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="min-w-0 lg:col-span-3">
          <Panel
            title="People"
            count={people.length}
            action={
              <div className="relative w-48 sm:w-60">
                <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: "var(--cc-muted)" }} />
                <Input id="office-team-search" aria-label="Search people" placeholder="Name or email" className="h-8 pl-8 text-[13px]" value={term} onChange={(e) => setTerm(e.target.value)} />
              </div>
            }
          >
            {members.isLoading ? <Loading text="Loading your team" /> : members.isError ? (
              <Empty compact title="The team couldn't be loaded" text="Refresh the page to try again." />
            ) : people.length === 0 ? (
              <Empty compact icon={Users} title={term ? "No one matches" : "No one yet"} />
            ) : (
              <Rows>
                {people.map((m) => {
                  const seesClients = m.sees_clients ?? m.role === "support_coordinator";
                  return (
                    <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                      <Avatar name={m.full_name || m.email} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-semibold">{m.full_name || m.email}</div>
                        <div className="truncate text-[12px]" style={{ color: "var(--cc-muted)" }}>{m.email}</div>
                      </div>
                      <div className="hidden flex-wrap justify-end gap-1 sm:flex">
                        <Chip tone={m.role === "managing_director" ? "purple" : "neutral"}>{nameOf(m.role).replace(" (support coordinator)", "")}</Chip>
                        {seesClients && <Chip tone="sky">{m.discipline || "Sees clients"}</Chip>}
                      </div>
                    </li>
                  );
                })}
              </Rows>
            )}
          </Panel>
        </div>

        <div className="min-w-0 lg:col-span-2">
          <Panel title="Invited" count={pending.length}>
            {invites.isLoading ? <Loading /> : pending.length === 0 ? (
              <Empty compact icon={MailPlus} title="No one waiting to join" text="People you invite show here until they set up their account." action={<Button variant="outline" size="sm" onClick={() => setInviting(true)}>Invite someone</Button>} />
            ) : (
              <Rows>
                {pending.map((inv) => (
                  <li key={inv.id} className="flex items-center gap-3 px-4 py-2.5">
                    <Avatar name={inv.email} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold">{inv.email}</div>
                      <div className="truncate text-[12px]" style={{ color: "var(--cc-muted)" }}>
                        {nameOf(inv.role)} · expires {fmtDate(inv.expires_at).replace(/ \d{4}$/, "")}
                      </div>
                    </div>
                    {canManage(inv) ? (
                      <div className="flex shrink-0 gap-1">
                        <Button size="icon" variant="ghost" aria-label={`Copy the sign-up link for ${inv.email}`} title="Copy sign-up link" onClick={() => copyLink.mutate(inv)}><Copy /></Button>
                        <Button size="icon" variant="ghost" aria-label={`Cancel the invitation to ${inv.email}`} title="Cancel invitation" onClick={() => cancel.mutate(inv)}><X /></Button>
                      </div>
                    ) : (
                      <span className="shrink-0 text-[11.5px]" style={{ color: "var(--cc-muted)" }}>Sent by the director</span>
                    )}
                  </li>
                ))}
              </Rows>
            )}
          </Panel>
        </div>
      </div>

      <Sheet open={inviting} onOpenChange={setInviting}>
        {inviting && <InvitePanel onDone={() => setInviting(false)} requireReAuth={requireReAuth} />}
      </Sheet>
    </OfficeLayout>
  );
}
