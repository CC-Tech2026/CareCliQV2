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

export type QuillAllowance = { person_credits: number; org_credits: number };

type PlansResponse = {
  plans: LivePlanPrice[];
  quill: Record<string, QuillAllowance>;
  quill_pack: { credits: number; price: number } | null;
};

/** Used until the API answers, and if it can't be reached. Same figures as
 * backend/app/services/quill_credits.py. */
const QUILL_FALLBACK: Record<string, QuillAllowance> = {
  small: { person_credits: 1000, org_credits: 8000 },
  medium: { person_credits: 1000, org_credits: 20000 },
  large: { person_credits: 1000, org_credits: 35000 },
  enterprise: { person_credits: 1000, org_credits: 60000 },
};
const PACK_FALLBACK = { credits: 1500, price: 5 };

const EMPTY: PlansResponse = { plans: [], quill: {}, quill_pack: null };

// One request per page load, shared by every component that shows a price.
let pending: Promise<PlansResponse> | null = null;

function loadPlans(): Promise<PlansResponse> {
  if (!pending) {
    pending = apiFetch("/api/platform-billing/signup/plans")
      .then((res) => (res.ok ? res.json() : EMPTY))
      .then((data) => ({
        plans: Array.isArray(data?.plans) ? (data.plans as LivePlanPrice[]) : [],
        quill: data?.quill && typeof data.quill === "object" ? data.quill : {},
        quill_pack: data?.quill_pack ?? null,
      }))
      .catch(() => EMPTY)
      .then((result) => {
        // Let a later mount retry if this one came back empty.
        if (result.plans.length === 0) pending = null;
        return result;
      });
  }
  return pending;
}

/** The prices Stripe checkout will actually charge, and the Quill credits
 * each plan includes, by tier. Until they arrive (or if the API can't be
 * reached) callers fall back to built-in figures. */
export function usePlanPrices() {
  const [data, setData] = useState<PlansResponse | null>(null);

  useEffect(() => {
    let alive = true;
    void loadPlans().then((d) => {
      if (alive) setData(d);
    });
    return () => {
      alive = false;
    };
  }, []);

  const plans = data?.plans ?? null;

  function live(tier: string) {
    return plans?.find((p) => p.tier === tier);
  }

  return {
    loaded: data !== null,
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
    quillFor(tier: string): QuillAllowance | undefined {
      return data?.quill[tier] ?? QUILL_FALLBACK[tier];
    },
    quillPack: data?.quill_pack ?? PACK_FALLBACK,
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

/** 8,000 */
export function formatCredits(n: number) {
  return n.toLocaleString("en-AU");
}
