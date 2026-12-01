/**
 * Settings: the practice coordinator role (practice_admin) for PBS
 * practices. Office staff who handle referrals, bookings, agreements and
 * billing, and never see clinical notes. Off until the managing director
 * switches it on; the director can also rename it. Coordinators see where it
 * stands. See backend/app/api/practice_admin_settings.py.
 */
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Briefcase } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { getPracticeAdminSettings, savePracticeAdminSettings } from "@/services/officeService";
import { createAccessGrant, listAccessGrants, revokeAccessGrant } from "@/services/accessGrantService";
import { getCoordinatorWorkerStats } from "@/services/coordinatorService";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const DEFAULT_NAME = "Practice coordinator";

export function PracticeCoordinatorCard() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const query = useOrgQuery(["practice-admin-setting"], { queryFn: getPracticeAdminSettings, retry: false });
  const s = query.data;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(s?.custom_labels?.practice_admin ?? "");
  }, [s?.custom_labels?.practice_admin]);

  async function save(body: Parameters<typeof savePracticeAdminSettings>[0], done: string) {
    setBusy(true);
    try {
      await savePracticeAdminSettings(body);
      await qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("practice-admin-setting") });
      toast({ title: done });
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  if (query.isLoading || !s) return null;
  const shownName = s.labels?.practice_admin || DEFAULT_NAME;

  return (
    <section className="space-y-3 rounded-2xl border border-cc-border bg-cc-surface p-5" aria-label={shownName}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 gap-3">
          <Briefcase size={18} className="mt-0.5 shrink-0" style={{ color: MUTED }} aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: TEXT }}>{shownName} role</p>
            <p className="mt-0.5 text-[13px]" style={{ color: MUTED }}>
              Office staff who handle referrals, the roster, service agreements and billing details, organisation-wide.
              They never see session notes, clinical records, incidents or pay.
            </p>
            <p className="mt-1.5 text-[13px] font-medium" style={{ color: TEXT }} role="status">
              {s.enabled
                ? `On. You can invite someone as a ${shownName.toLowerCase()}.`
                : "Off. No one can be invited as one, and anyone who has the role can't open anything."}
            </p>
          </div>
        </div>
        {s.can_change && (
          <Switch
            aria-label={`${shownName} role`}
            checked={s.enabled}
            disabled={busy}
            onCheckedChange={(on) => void save({ enabled: on }, on ? `${shownName} role is on` : `${shownName} role is off`)}
          />
        )}
      </div>

      {s.can_change && (
        <div className="flex items-start justify-between gap-4 border-t border-cc-border pt-3">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold" style={{ color: TEXT }}>Support workers on shifts</p>
            <p className="mt-0.5 text-[12px]" style={{ color: MUTED }}>
              Turn off if clients only see practitioners at appointments. The roster then leaves the {shownName.toLowerCase()}'s
              pages, and Appointments is where bookings happen.
            </p>
          </div>
          <Switch
            aria-label="Support workers on shifts"
            checked={s.uses_support_workers !== false}
            disabled={busy}
            onCheckedChange={(on) => void save({ uses_support_workers: on }, on ? "Roster shown" : "Roster hidden")}
          />
        </div>
      )}

      {s.can_change && s.enabled && <ClinicalAccess roleName={shownName} />}

      {s.can_change && (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-cc-border pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ role_labels: { practice_admin: name.trim() || null } }, "Name saved");
          }}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor="practice-coordinator-name">What your practice calls this role</Label>
            <Input
              id="practice-coordinator-name"
              maxLength={40}
              placeholder={DEFAULT_NAME}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button type="submit" variant="outline" disabled={busy || name.trim() === (s.custom_labels?.practice_admin ?? "")}>
            Save name
          </Button>
        </form>
      )}
    </section>
  );
}

const PERIODS = [7, 30, 90] as const;

function fmt(value: string) {
  return new Date(value).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

/** Temporary, read-only clinical access for one practice coordinator: session
 *  notes and clinical documents. Never restrictive-practice details,
 *  behaviour support plans or risk assessments. Ends on its own. */
function ClinicalAccess({ roleName }: { roleName: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const people = useOrgQuery(["practice-admin-setting", "people"], {
    queryFn: () => getCoordinatorWorkerStats().then((list) => list.filter((w) => w.role === "practice_admin")),
  });
  const grants = useOrgQuery(["practice-admin-setting", "clinical-grants"], {
    queryFn: () => listAccessGrants().then((all) => all.filter((g) => g.capability === "clinical_view" && g.status === "active")),
  });
  const [personId, setPersonId] = useState("");
  const [days, setDays] = useState<number>(30);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("practice-admin-setting") || q.queryKey.includes("access-grants") });
  const nameOf = (id: string) => {
    const p = (people.data ?? []).find((x) => x.id === id);
    return p?.full_name || p?.email || "Someone";
  };

  async function give() {
    setBusy(true);
    try {
      const expires = new Date(Date.now() + days * 86_400_000).toISOString();
      await createAccessGrant({ granted_to_user_id: personId, capability: "clinical_view", expires_at: expires, reason: reason.trim() || undefined });
      toast({ title: `${nameOf(personId)} can read clinical records for ${days} days` });
      setPersonId("");
      setReason("");
      await refresh();
    } catch (err) {
      toast({ title: "Not given", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  async function end(id: string) {
    setBusy(true);
    try {
      await revokeAccessGrant(id);
      toast({ title: "Clinical access ended" });
      await refresh();
    } catch (err) {
      toast({ title: "Couldn't end it", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  const active = grants.data ?? [];
  const list = people.data ?? [];
  return (
    <div className="space-y-3 border-t border-cc-border pt-3">
      <div>
        <p className="text-[13px] font-semibold" style={{ color: TEXT }}>Clinical access</p>
        <p className="mt-0.5 text-[12px]" style={{ color: MUTED }}>
          Let a {roleName.toLowerCase()} read session notes and clinical documents for a set time, for example while
          covering intake. Read only. Behaviour support plans, risk assessments and anything about restrictive practices
          stay hidden. It ends on its own.
        </p>
      </div>

      {active.length > 0 && (
        <ul className="divide-y divide-cc-border rounded-xl border border-cc-border">
          {active.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1 text-[13px]" style={{ color: TEXT }}>
                <span className="font-semibold">{nameOf(g.granted_to_user_id)}</span>
                <span style={{ color: MUTED }}> until {fmt(g.expires_at)}{g.reason ? ` · ${g.reason}` : ""}</span>
              </div>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void end(g.id)}>End now</Button>
            </li>
          ))}
        </ul>
      )}

      {list.length === 0 ? (
        <p className="text-[12px]" style={{ color: MUTED }}>No one has this role yet. Invite someone first.</p>
      ) : (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (personId) void give();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="clinical-person">Who</Label>
              <select
                id="clinical-person"
                className="h-9 w-full rounded-md border border-cc-border bg-transparent px-3 text-sm"
                value={personId}
                onChange={(e) => setPersonId(e.target.value)}
              >
                <option value="">Choose a person</option>
                {list.map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="clinical-days">For</Label>
              <select
                id="clinical-days"
                className="h-9 w-full rounded-md border border-cc-border bg-transparent px-3 text-sm"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                {PERIODS.map((d) => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="clinical-reason">Why (kept in the audit log)</Label>
              <Input id="clinical-reason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Covering intake while Sam is on leave" />
            </div>
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={!personId || busy}>Give access</Button>
          </div>
        </form>
      )}
    </div>
  );
}
