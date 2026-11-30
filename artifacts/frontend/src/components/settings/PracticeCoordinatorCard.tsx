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
