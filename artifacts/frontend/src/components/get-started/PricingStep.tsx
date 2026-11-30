import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, Building2, Check, Loader2, Users } from "lucide-react";
import { apiFetch } from "@/lib/api-fetch";
import { useToast } from "@/hooks/use-toast";
import { SIGNATURE, INK, QUIET_INK, RULE, PAPER, DISPLAY_FONT, GetStartedShell, Reveal } from "./shared";
import { formatCredits, formatPlanPrice, perUserLine, usePlanPrices } from "./plan-prices";

type AbbrevStatus = "idle" | "checking" | "available" | "taken" | "invalid";

/** 4-letter org abbreviation, e.g. "HARV" for Harbour View, the suffix on
 * every staff member's auto-generated employee ID (SW003HARV). Must be
 * globally unique; live-checked here rather than on Stripe's hosted page
 * since that page can't call our backend mid-fill. */
function useOrgAbbrev() {
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<AbbrevStatus>("idle");

  useEffect(() => {
    const candidate = value.trim().toUpperCase();
    if (candidate.length === 0) {
      setStatus("idle");
      return;
    }
    if (!/^[A-Z]{4}$/.test(candidate)) {
      setStatus("invalid");
      return;
    }
    setStatus("checking");
    const timer = setTimeout(() => {
      apiFetch(`/api/platform-billing/signup/check-org-abbrev?value=${encodeURIComponent(candidate)}`)
        .then((res) => (res.ok ? res.json() : { available: false }))
        .then((data) => setStatus(data.available ? "available" : "taken"))
        .catch(() => setStatus("idle"));
    }, 400);
    return () => clearTimeout(timer);
  }, [value]);

  return { value, setValue, status, normalized: value.trim().toUpperCase() };
}

// "micro" is an older plan some organisations are still on; new sign-ups
// choose from TIERS below.
export type PlanTier = "micro" | "small" | "medium" | "large" | "enterprise";

/** Where "Talk to us" goes: the contact form on the marketing site. */
export const CONTACT_URL = "https://carecliq.com.au/contact#waitlist";

/** The plans on sale. What's charged is the Stripe price with the lookup key
 * "<tier>_monthly"; the page shows that live amount (usePlanPrices), and
 * `price` here is only the fallback when Stripe can't be reached. */
export const TIERS: Array<{
  tier: PlanTier;
  name: string;
  icon: typeof Users;
  range: string;
  price: number;
  /** Largest team on the plan, for the per-user line. */
  maxUsers?: number;
  note: string;
  /** Arranged with us, not bought through checkout. */
  contactOnly?: boolean;
}> = [
  {
    tier: "small",
    name: "Small",
    icon: Users,
    range: "1 to 25 users",
    price: 280,
    maxUsers: 25,
    note: "For a sole trader or a small team running its own shifts, staff and participants.",
  },
  {
    tier: "medium",
    name: "Medium",
    icon: Building2,
    range: "26 to 55 users",
    price: 680,
    maxUsers: 55,
    note: "For an established provider with several coordinators and a larger workforce.",
  },
  {
    tier: "large",
    name: "Large",
    icon: Building2,
    range: "56 to 99 users",
    price: 880,
    maxUsers: 99,
    note: "For a provider with several teams or sites, running bigger rosters across regions.",
  },
  {
    tier: "enterprise",
    name: "Enterprise",
    icon: Building2,
    range: "100 or more users",
    price: 1800,
    note: "For a large organisation that wants its plan, setup and support arranged with our team.",
    contactOnly: true,
  },
];

/** More users than the largest plan. */
export const LARGER_TEAMS_NOTE = "Organisations with 100 or more users can talk to us to arrange Enterprise.";

/** What a Quill credit is, for the line under the plans. */
export function quillExplainer(pack: { credits: number; price: number }) {
  return `Quill is the assistant built into CareCliQ for directors and coordinators. Most questions use one or two credits. Credits renew on the 1st of each month, and they can add ${formatCredits(pack.credits)} more for ${formatPlanPrice(pack.price)} + GST.`;
}

export const SHARED_FEATURES = [
  "Unlimited participants and notes",
  "Shift-linked progress notes, written in the moment",
  "Compliance and audit exports, ready any time",
  "One record per person, visible to the whole team",
];

type Props = {
  /** Set when the visitor arrived via the Recommendation step. Unset (skipped
   * straight to pricing) — no plan gets any recommendation treatment at all. */
  recommendedTier?: PlanTier;
};

export function PricingStep({ recommendedTier }: Props) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [busyTier, setBusyTier] = useState<PlanTier | null>(null);
  const orgAbbrev = useOrgAbbrev();
  const livePrices = usePlanPrices();

  async function handleChoose(tier: PlanTier) {
    if (busyTier) return;
    if (orgAbbrev.status !== "available") {
      toast({
        title: "Organisation abbreviation required",
        description: "Enter a 4-letter abbreviation for your organisation and wait for it to be confirmed as available.",
        variant: "destructive",
      });
      return;
    }
    setBusyTier(tier);
    try {
      const res = await apiFetch("/api/platform-billing/signup/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan_tier: tier, org_abbrev: orgAbbrev.normalized }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.detail === "string" ? body.detail : "Could not start checkout.");
      }
      const data = await res.json();
      if (!data.checkout_url) throw new Error("Could not start checkout.");
      window.location.href = data.checkout_url;
    } catch (err) {
      toast({
        title: "Couldn't start checkout",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
      setBusyTier(null);
    }
  }

  const abbrevReady = orgAbbrev.status === "available";
  const abbrevBad = orgAbbrev.status === "taken" || (orgAbbrev.status === "invalid" && orgAbbrev.value.length > 0);

  return (
    <GetStartedShell step={6}>
      {/* Heading on the left, organisation code on the right, so the plans
          table fits a laptop window without scrolling. */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_minmax(0,430px)] gap-8 lg:gap-14 items-end">
        <Reveal>
          <h1
            className="text-[40px] sm:text-[52px] [@media(max-height:820px)]:sm:text-[42px] font-bold tracking-tight leading-[1.02]"
            style={{ color: INK, fontFamily: DISPLAY_FONT }}
          >
            Your first month is on us.
          </h1>
          <p className="mt-3 max-w-xl text-[16px] leading-relaxed" style={{ color: QUIET_INK }}>
            Pick the plan sized to your team. Every plan runs the same platform, so there's nothing
            to upgrade into later.{livePrices.gstSuffix(TIERS[0].tier) === "+ GST" ? " Prices exclude GST." : " Prices include GST."}
          </p>
        </Reveal>

        <Reveal delay={150}>
          <div>
            <label htmlFor="org-abbrev" className="text-[15px] font-semibold" style={{ color: INK }}>
              First, a 4-letter code for your organisation
            </label>
            <p className="mt-1 text-[13.5px]" style={{ color: QUIET_INK }}>
              It ends every staff member's employee ID, so pick something you'll recognise.
            </p>
            <div className="mt-3 flex items-center gap-4">
              <input
                id="org-abbrev"
                type="text"
                value={orgAbbrev.value}
                onChange={(e) => orgAbbrev.setValue(e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 4))}
                placeholder="HARV"
                maxLength={4}
                autoComplete="off"
                aria-invalid={abbrevBad}
                aria-describedby="org-abbrev-status"
                className="w-[150px] bg-transparent py-0.5 text-[34px] font-bold tracking-[0.18em] uppercase outline-none placeholder:opacity-25"
                style={{
                  color: INK,
                  fontFamily: DISPLAY_FONT,
                  borderBottom: `2px solid ${abbrevBad ? "#DC2626" : abbrevReady ? "var(--cc-green)" : INK}`,
                }}
              />
              <p id="org-abbrev-status" className="text-[14px] font-semibold flex items-center gap-1.5" aria-live="polite">
                {orgAbbrev.status === "checking" && (
                  <span className="flex items-center gap-1.5" style={{ color: QUIET_INK }}>
                    <Loader2 size={14} className="animate-spin" /> Checking
                  </span>
                )}
                {abbrevReady && (
                  <span className="flex items-center gap-1.5" style={{ color: "var(--cc-green)" }}>
                    <Check size={16} strokeWidth={3} /> It's yours
                  </span>
                )}
                {orgAbbrev.status === "taken" && <span style={{ color: "#DC2626" }}>Already taken. Try another.</span>}
                {orgAbbrev.status === "invalid" && orgAbbrev.value.length > 0 && (
                  <span style={{ color: QUIET_INK }}>
                    {4 - orgAbbrev.value.length} more letter{4 - orgAbbrev.value.length === 1 ? "" : "s"}
                  </span>
                )}
              </p>
            </div>
            <p aria-hidden className="mt-3 text-[13px] font-semibold" style={{ color: QUIET_INK }}>
              Staff IDs will look like{" "}
              <span className="tracking-wide tabular-nums" style={{ fontFamily: DISPLAY_FONT, color: INK }}>
                SW003
                <span style={{ color: orgAbbrev.normalized ? SIGNATURE : QUIET_INK }}>{orgAbbrev.normalized.padEnd(4, "_")}</span>
              </span>
            </p>
          </div>
        </Reveal>
      </div>

      <Reveal delay={300} className="mt-9 [@media(max-height:820px)]:mt-6">
        <div
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 rounded-[24px] overflow-hidden transition-opacity duration-500"
          style={{ border: `1px solid ${RULE}`, opacity: abbrevReady ? 1 : 0.55 }}
        >
          {TIERS.map(({ tier, name, range, price: fallbackPrice, maxUsers, note, contactOnly }, i) => {
            const isRecommended = recommendedTier === tier;
            const price = contactOnly ? fallbackPrice : livePrices.priceFor(tier, fallbackPrice);
            const viaContact = contactOnly || !livePrices.available(tier);
            const filled = isRecommended || !recommendedTier;
            const quill = livePrices.quillFor(tier);
            const buttonStyle = filled
              ? { background: INK, color: PAPER }
              : { background: "transparent", color: INK, border: `1.5px solid ${INK}` };
            return (
              <div
                key={tier}
                className={`relative flex flex-col px-7 py-6 [@media(max-height:820px)]:py-5 ${i > 0 ? "border-t" : ""} ${i % 2 === 1 ? "md:border-l" : ""} ${i < 2 ? "md:border-t-0" : ""} ${i > 0 ? "xl:border-t-0 xl:border-l" : ""}`}
                style={{ borderColor: RULE }}
              >
                {isRecommended && <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: SIGNATURE }} />}
                <p className="text-[12.5px] font-semibold min-h-[18px]" style={{ color: SIGNATURE }}>
                  {isRecommended ? "Our suggestion for you" : ""}
                </p>
                <h2 className="mt-1 text-[24px] font-bold tracking-tight" style={{ color: INK, fontFamily: DISPLAY_FONT }}>
                  {name}
                </h2>
                <p className="text-[14px]" style={{ color: QUIET_INK }}>
                  {range}
                </p>
                <p className="mt-4 flex items-baseline gap-1.5">
                  <span className="text-[40px] leading-none font-bold tracking-tight tabular-nums" style={{ color: INK, fontFamily: DISPLAY_FONT }}>
                    {formatPlanPrice(price)}
                  </span>
                  <span className="text-[14px]" style={{ color: QUIET_INK }}>
                    / month {livePrices.gstSuffix(tier)}
                  </span>
                </p>
                <p className="mt-2 text-[13px] min-h-[20px]" style={{ color: QUIET_INK }}>
                  {maxUsers ? perUserLine(price, maxUsers) : contactOnly ? "Set up with our team" : ""}
                </p>
                <p className="mt-2 text-[14px] leading-relaxed" style={{ color: INK }}>
                  {note}
                </p>
                <ul className="mt-3 flex-1 space-y-1.5 text-[13.5px] leading-snug" style={{ color: INK }}>
                  {quill && (
                    <>
                      <li className="flex gap-2">
                        <Check size={15} strokeWidth={2.5} className="mt-0.5 shrink-0" style={{ color: SIGNATURE }} />
                        <span>
                          <span className="font-semibold tabular-nums">{formatCredits(quill.org_credits)}</span> Quill credits a
                          month for your team
                        </span>
                      </li>
                      <li className="flex gap-2">
                        <Check size={15} strokeWidth={2.5} className="mt-0.5 shrink-0" style={{ color: SIGNATURE }} />
                        <span>Up to {formatCredits(quill.person_credits)} each for directors and coordinators</span>
                      </li>
                    </>
                  )}
                  {contactOnly && (
                    <li className="flex gap-2">
                      <Check size={15} strokeWidth={2.5} className="mt-0.5 shrink-0" style={{ color: SIGNATURE }} />
                      <span>A dedicated account manager</span>
                    </li>
                  )}
                </ul>
                {viaContact ? (
                  <a
                    href={CONTACT_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group mt-5 h-12 rounded-full text-[14.5px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    style={buttonStyle}
                  >
                    Talk to us
                    <ArrowRight size={16} className="transition-transform duration-300 group-hover:translate-x-1" />
                  </a>
                ) : (
                <button
                  type="button"
                  onClick={() => void handleChoose(tier)}
                  disabled={busyTier !== null || !abbrevReady}
                  className="group mt-5 h-12 rounded-full text-[14.5px] font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:cursor-not-allowed"
                  style={buttonStyle}
                >
                  {busyTier === tier ? <Loader2 size={15} className="animate-spin" /> : null}
                  {abbrevReady ? "Start free month" : "Add your code first"}
                  {abbrevReady && busyTier !== tier && (
                    <ArrowRight size={16} className="transition-transform duration-300 group-hover:translate-x-1" />
                  )}
                </button>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-[13.5px] leading-relaxed" style={{ color: QUIET_INK }}>
          {quillExplainer(livePrices.quillPack)} {LARGER_TEAMS_NOTE}
        </p>

        <div className="mt-5 flex flex-col md:flex-row md:items-start md:justify-between gap-3 md:gap-10">
          <p className="text-[13.5px] leading-relaxed" style={{ color: QUIET_INK }}>
            <span className="font-semibold" style={{ color: INK }}>
              Every plan includes
            </span>{" "}
            {SHARED_FEATURES.map((f) => f.toLowerCase()).join(" · ")}.
          </p>
          <p className="shrink-0 text-[13.5px]" style={{ color: QUIET_INK }}>
            Already with us?{" "}
            <button
              type="button"
              onClick={() => navigate("/login")}
              className="font-semibold underline underline-offset-4"
              style={{ color: INK }}
            >
              Sign in
            </button>
          </p>
        </div>
      </Reveal>
    </GetStartedShell>
  );
}
