import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";

export type LivePlanPrice = {
  tier: string;
  /** Dollars, e.g. 280. */
  amount: number;
  currency: string;
  /** "exclusive": GST is added at checkout. "inclusive": already in the amount. */
  tax_behavior: "exclusive" | "inclusive" | "unspecified";
  interval: string | null;
};

// One request per page load, shared by every component that shows a price.
let pending: Promise<LivePlanPrice[]> | null = null;

function loadPlanPrices(): Promise<LivePlanPrice[]> {
  if (!pending) {
    pending = apiFetch("/api/platform-billing/signup/plans")
      .then((res) => (res.ok ? res.json() : { plans: [] }))
      .then((data) => (Array.isArray(data?.plans) ? (data.plans as LivePlanPrice[]) : []))
      .catch(() => [] as LivePlanPrice[])
      .then((plans) => {
        // Let a later mount retry if this one came back empty.
        if (plans.length === 0) pending = null;
        return plans;
      });
  }
  return pending;
}

/** The prices Stripe checkout will actually charge, by tier. Until they
 * arrive (or if Stripe can't be reached) callers fall back to their own
 * built-in figure. */
export function usePlanPrices() {
  const [plans, setPlans] = useState<LivePlanPrice[] | null>(null);

  useEffect(() => {
    let alive = true;
    void loadPlanPrices().then((p) => {
      if (alive) setPlans(p);
    });
    return () => {
      alive = false;
    };
  }, []);

  function live(tier: string) {
    return plans?.find((p) => p.tier === tier);
  }

  return {
    loaded: plans !== null,
    /** False once loaded when Stripe has no price for the tier yet, so the
     * page offers "Talk to us" instead of a checkout that would fail. */
    available(tier: string) {
      return plans === null || plans.length === 0 || Boolean(live(tier));
    },
    priceFor(tier: string, fallback: number) {
      return live(tier)?.amount ?? fallback;
    },
    /** "+ GST" unless Stripe's price already includes it. */
    gstSuffix(tier: string) {
      return live(tier)?.tax_behavior === "inclusive" ? "incl. GST" : "+ GST";
    },
  };
}

/** $280, $1,800, or $280.50 when there are cents. */
export function formatPlanPrice(amount: number) {
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `$${amount.toLocaleString("en-AU", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** "$11.20 per user with 25 users", worked out from the live price. */
export function perUserLine(amount: number, maxUsers: number) {
  return `$${(amount / maxUsers).toFixed(2)} per user with ${maxUsers} users`;
}
