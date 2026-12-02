import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api-fetch";
import { SettingsCard, SettingsLoading } from "@/components/settings/SettingsKit";

export type AgreementCheckLevel = "warn" | "reason" | "strict";

const KEY = ["settings", "agreement-checks"] as const;

const LEVELS: Array<{ value: AgreementCheckLevel; title: string; detail: string }> = [
  {
    value: "warn",
    title: "Warn only",
    detail:
      "Verification shows anything outside the service agreement, but shifts can be billed without a reason. For while existing participants' agreements are being entered.",
  },
  {
    value: "reason",
    title: "Reason needed",
    detail:
      "Billing anything outside the agreement (no agreement, a support that isn't on it, outside its dates, unsigned, or over its hours) needs a reason, saved with the verification.",
  },
  {
    value: "strict",
    title: "Strict",
    detail:
      "As above, and no shift can be rostered on a day that no signed agreement with supports covers.",
  },
];

/** How strictly shifts are held to each participant's service agreement.
 * The managing director chooses; everyone else sees it read-only. */
export function AgreementCheckCard() {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canEdit = user?.role === "managing_director";
  const query = useOrgQuery<{ level: AgreementCheckLevel }>([...KEY], {
    queryFn: async () => {
      const res = await apiFetch("/api/settings/agreement-checks");
      if (!res.ok) throw new Error("Couldn't load this setting.");
      return res.json();
    },
  });
  const saved = query.data?.level ?? "reason";
  const [level, setLevel] = useState<AgreementCheckLevel>(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setLevel(saved), [saved]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiFetch("/api/settings/agreement-checks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.detail === "string" ? body.detail : "Couldn't save.");
      }
      queryClient.setQueryData([user?.organizationId ?? "__no_org__", ...KEY], await res.json());
      toast({ title: "Saved", description: `${LEVELS.find((l) => l.value === level)?.title} from now on.` });
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const title = "Shifts outside the service agreement";
  const description = canEdit
    ? "How strictly shifts are held to each participant's service agreement when they're rostered and verified."
    : "How strictly shifts are held to each participant's service agreement. Only the managing director can change this.";

  if (query.isLoading) {
    return <SettingsCard title={title} description={description}><SettingsLoading /></SettingsCard>;
  }

  return (
    <SettingsCard
      title={title}
      description={description}
      flush
      footer={canEdit && level !== saved ? (
        <>
          <Button variant="outline" onClick={() => setLevel(saved)} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save
          </Button>
        </>
      ) : undefined}
    >
      <div role="radiogroup" aria-label="Shifts outside the service agreement" className="divide-y divide-cc-border">
        {LEVELS.map((option) => (
          <label
            key={option.value}
            className={"flex items-start gap-3 px-5 py-3.5 " + (canEdit ? "cursor-pointer hover:bg-cc-soft/60" : "")}
            style={{
              opacity: !canEdit && level !== option.value ? 0.6 : 1,
            }}
          >
            <input
              type="radio"
              name="agreement-check-level"
              value={option.value}
              checked={level === option.value}
              disabled={!canEdit || saving}
              onChange={() => setLevel(option.value)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--cc-brand-purple)]"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium" style={{ color: "var(--cc-text)" }}>
                {option.title}
                {option.value === "reason" && <span className="font-normal" style={{ color: "var(--cc-muted)" }}> (default)</span>}
              </span>
              <span className="mt-0.5 block text-[13px] leading-5" style={{ color: "var(--cc-muted)" }}>{option.detail}</span>
            </span>
          </label>
        ))}
      </div>
    </SettingsCard>
  );
}
