import { useEffect, useState } from "react";
import { CreditCard, ChevronDown, Download, Loader2 } from "lucide-react";
import { SettingsCard, SettingsRow } from "@/components/settings/SettingsKit";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { CORAL } from "@/lib/shift-utils";
import {
  getPrivacyOverview,
  listPrivacyPolicyVersions,
  requestDataExport,
  setAnalyticsOptOut,
  type PrivacyOverview,
} from "@/services/complianceService";

type WorkerPrivacyProps = {
  showHeader?: boolean;
  /** Settings embeds this and can jump to its own Billing tab; the standalone
   * /worker/privacy route (workers only, never MD) leaves this unset. */
  onManageSubscription?: () => void;
};

export default function WorkerPrivacy({ showHeader = true, onManageSubscription }: WorkerPrivacyProps = {}) {
  const { user } = useAuth();
  const isMD = user?.role === "managing_director";
  const { toast } = useToast();
  const { translate, translateParams } = useAccessibility();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<PrivacyOverview | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [versions, setVersions] = useState<Array<{ version: string; published_at: string; is_current?: boolean }>>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [analyticsBusy, setAnalyticsBusy] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([getPrivacyOverview(), listPrivacyPolicyVersions()])
      .then(([data, vers]) => {
        if (!active) return;
        setOverview(data);
        setVersions(vers.versions ?? []);
      })
      .catch((err) => {
        if (!active) return;
        toast({
          title: translate("privacy.loadFailed"),
          description: err instanceof Error ? err.message : translate("toast.tryAgain"),
          variant: "destructive",
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [toast, translate]);

  async function handleExport() {
    setExportBusy(true);
    try {
      const result = await requestDataExport();
      toast({ title: translate("privacy.exportRequested"), description: result.message });
    } catch (err) {
      toast({
        title: translate("privacy.exportFailed"),
        description: err instanceof Error ? err.message : translate("toast.tryAgain"),
        variant: "destructive",
      });
    } finally {
      setExportBusy(false);
    }
  }

  async function handleAnalyticsToggle(checked: boolean) {
    setAnalyticsBusy(true);
    try {
      await setAnalyticsOptOut(checked);
      setOverview((prev) => (prev ? { ...prev, analytics_opt_out: checked } : prev));
      toast({
        title: checked
          ? translate("privacy.analyticsOptOutEnabled")
          : translate("privacy.analyticsOptOutDisabled"),
      });
    } catch (err) {
      toast({
        title: translate("privacy.preferenceUpdateFailed"),
        description: err instanceof Error ? err.message : translate("toast.tryAgain"),
        variant: "destructive",
      });
    } finally {
      setAnalyticsBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-cc-plum" />
        <span className="sr-only">{translate("common.loading")}</span>
      </div>
    );
  }

  return (
    <div className={showHeader ? "mx-auto max-w-3xl space-y-4 pb-10" : "space-y-4"}>
      {showHeader && (
        <div>
          <p className="sr-only" style={{ color: CORAL }}>
            {translate("privacy.eyebrow")}
          </p>
          <h1 className="mt-1 text-2xl font-black tracking-tight" style={{ color: "var(--cc-text)" }}>
            {translate("privacy.title")}
          </h1>
          <p className="mt-2 text-sm text-cc-muted">
            {translate("privacy.subtitle")}
          </p>
        </div>
      )}

      <SettingsCard title={translate("privacy.dataHeld")} flush>
        {(overview?.data_categories ?? []).map((cat) => (
          <div key={cat.id} className="px-5 py-3.5">
            <p className="text-sm font-medium text-cc-text">{cat.title}</p>
            <p className="mt-0.5 text-[13px] leading-5 text-cc-muted">{cat.description}</p>
            <p className="mt-1 text-xs text-cc-muted">
              {translate("privacy.retention")} <span className="font-medium text-cc-text">{cat.retention}</span>
            </p>
          </div>
        ))}
      </SettingsCard>

      <SettingsCard
        title={translate("privacy.downloadData")}
        description={translate("privacy.downloadHint")}
        footer={
          <Button type="button" disabled={exportBusy} onClick={() => void handleExport()}>
            {exportBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {translate("privacy.downloadMyData")}
          </Button>
        }
      />

      <SettingsCard title={translate("privacy.policy")}>
        <p className="text-sm leading-6 text-cc-text">
          {overview?.privacy_policy.summary_text}
        </p>
        {overview?.privacy_policy.published_at && (
          <p className="mt-2 text-xs text-cc-muted">
            {translateParams("privacy.lastUpdated", {
              date: new Date(overview.privacy_policy.published_at).toLocaleDateString(),
              version: overview.privacy_policy.version,
            })}
          </p>
        )}
        <button
          type="button"
          aria-expanded={policyOpen}
          className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-cc-plum"
          onClick={() => setPolicyOpen(!policyOpen)}
        >
          {translate("privacy.versionHistory")} <ChevronDown className={policyOpen ? "rotate-180 transition-transform" : "transition-transform"} size={16} />
        </button>
        {policyOpen && (
          <ul className="mt-2 space-y-1 text-[13px] text-cc-muted">
            {versions.map((v) => (
              <li key={v.version}>
                {translateParams("privacy.versionEntry", {
                  version: v.version,
                  date: v.published_at ? new Date(v.published_at).toLocaleDateString() : translate("common.emDash"),
                  current: v.is_current ? ` ${translate("privacy.current")}` : "",
                })}
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard flush>
        <SettingsRow
          title={translate("privacy.analyticsOptOut")}
          description={translate("privacy.analyticsOptOutHint")}
          control={
            <Switch
              aria-label={translate("privacy.analyticsOptOut")}
              checked={overview?.analytics_opt_out ?? false}
              disabled={analyticsBusy}
              onCheckedChange={(v) => void handleAnalyticsToggle(v)}
            />
          }
        />
      </SettingsCard>

      {isMD ? (
        <SettingsCard
          title={translate("privacy.mdUnsubscribeTitle")}
          description={translate("privacy.mdUnsubscribeHint")}
          footer={onManageSubscription ? (
            <Button type="button" variant="outline" onClick={onManageSubscription}>
              <CreditCard className="h-4 w-4" /> {translate("privacy.manageSubscription")}
            </Button>
          ) : undefined}
        />
      ) : (
        <SettingsCard
          title={translate("privacy.staffDeletionTitle")}
          description={translate("privacy.staffDeletionHint")}
        />
      )}
    </div>
  );
}
