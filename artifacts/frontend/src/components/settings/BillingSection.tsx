import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowUpRight, CreditCard, RefreshCw, ShieldCheck } from "lucide-react";
import { apiFetch } from "@/lib/api-fetch";
import { useAuth } from "@/contexts/AuthContext";
import { useMyAccessGrants } from "@/hooks/useMyAccessGrants";
import { TemporaryAccessBanner } from "@/components/TemporaryAccessBanner";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsLoading, SettingsRow, SettingsSection, SettingsTag } from "@/components/settings/SettingsKit";

type SubscriptionStatus = {
  plan_tier: string | null;
  subscription_status: string | null;
  trial_ends_at: string | null;
  stripe_customer_id: string | null;
};
const PLAN_NAMES: Record<string, string> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
  enterprise: "Enterprise",
};
const STATUS_NAMES: Record<string, string> = {
  trialing: "Free trial",
  active: "Active",
  past_due: "Payment overdue",
  canceled: "Cancelled",
  unpaid: "Unpaid",
  incomplete: "Setup incomplete",
  incomplete_expired: "Setup expired",
  paused: "Paused",
};

export function BillingSection() {
  const { user } = useAuth();
  const isMD = user?.role === "managing_director";
  const { hasCapability, grantFor } = useMyAccessGrants();
  const allowed = isMD || hasCapability("platform_billing");
  const billingGrant = !isMD ? grantFor("platform_billing") : undefined;
  const [status, setStatus] = useState<SubscriptionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    setLoading(true);
    setError(false);
    apiFetch("/api/platform-billing/status")
      .then(async (response) => {
        if (!response.ok) throw new Error("Subscription unavailable");
        return response.json();
      })
      .then((data) => {
        if (!cancelled) setStatus(data);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, attempt]);
  if (!allowed) return null;
  const hasPlan = Boolean(status?.plan_tier || status?.subscription_status);
  const needsPayment = ["past_due", "unpaid", "incomplete"].includes(
    status?.subscription_status ?? "",
  );
  const trialDate = status?.trial_ends_at
    ? new Date(status.trial_ends_at)
    : null;
  const trialEnd =
    trialDate && Number.isFinite(trialDate.getTime())
      ? trialDate.toLocaleDateString("en-AU", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : null;
  const planName = status?.plan_tier
    ? (PLAN_NAMES[status.plan_tier] ?? status.plan_tier)
    : hasPlan
      ? "Plan details pending"
      : "No plan selected";
  const statusName = status?.subscription_status
    ? (STATUS_NAMES[status.subscription_status] ?? status.subscription_status.replaceAll("_", " "))
    : null;
  return (
    <SettingsSection
      labelledBy="subscription-heading"
      title="Billing & subscription"
      description="Your organisation's CareCliQ plan and payment settings."
      actions={
        <span className="inline-flex items-center gap-1.5 text-xs text-cc-muted">
          <ShieldCheck size={14} /> Managing director access
        </span>
      }
    >
      {billingGrant && <TemporaryAccessBanner grant={billingGrant} label="Platform subscription billing" />}
      {loading ? (
        <SettingsCard title="Current plan">
          <SettingsLoading label="Loading subscription..." />
        </SettingsCard>
      ) : error ? (
        <div role="alert">
          <SettingsCard
            title="Subscription details are unavailable"
            description="We couldn't retrieve your current plan. Try loading it again."
            footer={
              <Button variant="outline" onClick={() => setAttempt((v) => v + 1)}>
                <RefreshCw size={16} /> Retry subscription
              </Button>
            }
          />
        </div>
      ) : (
        <SettingsCard
          title="Current plan"
          description={
            needsPayment
              ? "Review your payment method and outstanding balance in billing management."
              : status?.subscription_status === "canceled"
                ? "Review your billing account to manage or restart your subscription."
                : hasPlan
                  ? "Change plan, update your payment method and download subscription invoices in billing management."
                  : "Choose a CareCliQ plan for your organisation to get started."
          }
          flush
          footer={
            <Button asChild>
              <Link href="/platform-billing">
                <CreditCard size={16} />
                {hasPlan || status?.stripe_customer_id ? "Manage plan & billing" : "Choose a plan"}
                <ArrowUpRight size={16} />
              </Link>
            </Button>
          }
        >
          <SettingsRow
            title="Plan"
            control={
              <span className="flex items-center gap-2">
                <span className="text-sm font-semibold text-cc-text">{planName}</span>
                {statusName && <SettingsTag tone={needsPayment ? "warning" : "neutral"}>{statusName}</SettingsTag>}
              </span>
            }
          />
          {status?.subscription_status === "trialing" && trialEnd && (
            <SettingsRow title="Trial ends" control={<span className="text-sm font-semibold text-cc-text">{trialEnd}</span>} />
          )}
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
