import { useState } from "react";
import { startQuillTopUp, type QuillCredits } from "@/services/chatboxService";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const LINK = "var(--cc-plum)";
const CTA = "var(--cc-cta)";

/** Quill's credits: a monthly allowance per person that renews on the 1st,
 * plus packs they can buy when they can't wait for the renewal. */

export function renewsLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "long" });
}

export function packPrice(c: QuillCredits): string {
  const dollars = c.pack.price_cents / 100;
  const price = dollars.toLocaleString("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: dollars % 1 ? 2 : 0 });
  return c.pack.gst_added ? `${price} + GST` : price;
}

const QUICK_DOLLARS = [5, 10, 20, 50];

function aud(cents: number, { gst = false }: { gst?: boolean } = {}) {
  const dollars = cents / 100;
  const text = dollars.toLocaleString("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: dollars % 1 ? 2 : 0 });
  return gst ? `${text} + GST` : text;
}

/** The buying rules, from a newer API or worked out from the pack on an older one. */
function rulesOf(c: QuillCredits) {
  if (c.topup) return c.topup;
  return {
    credits_per_dollar: (c.pack.credits * 100) / c.pack.price_cents,
    min_cents: c.pack.price_cents,
    max_cents: c.pack.price_cents,
    step_cents: c.pack.price_cents,
    monthly_limit_cents: 0,
    spent_this_month_cents: 0,
    left_this_month_cents: c.packs_left_this_month > 0 ? c.pack.price_cents : 0,
    currency: c.pack.currency,
    gst_added: c.pack.gst_added,
  };
}

/** Sends the person to Stripe Checkout for the amount they chose, and back here after. */
function useBuy() {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function buy(amountCents: number) {
    setStarting(true);
    setError(null);
    try {
      const url = await startQuillTopUp(`${window.location.pathname}${window.location.search}`, amountCents);
      window.location.assign(url);
    } catch (err) {
      setStarting(false);
      setError((err as Error)?.message || "Checkout couldn't be started. Please try again.");
    }
  }
  return { buy, starting, error };
}

/** Choose how much to spend; the credits it buys show as you go. Whole
 *  dollars, between the minimum and what's left this month. */
function BuyCredits({ credits, compact = false }: { credits: QuillCredits; compact?: boolean }) {
  const rules = rulesOf(credits);
  const { buy, starting, error } = useBuy();
  const maxNow = Math.min(rules.max_cents, rules.left_this_month_cents);
  const quick = QUICK_DOLLARS.map((d) => d * 100).filter((c) => c >= rules.min_cents && c <= maxNow);
  const [cents, setCents] = useState<number>(() => (quick.includes(2000) ? 2000 : quick[0] ?? rules.min_cents));
  const [typed, setTyped] = useState("");
  const amount = typed.trim() ? Math.round(Number(typed) * 100) : cents;
  const valid = Number.isFinite(amount) && amount >= rules.min_cents && amount <= maxNow && amount % rules.step_cents === 0;
  const creditCount = valid ? Math.floor((amount / 100) * rules.credits_per_dollar) : 0;
  const blocked = !!credits.paused_reason || maxNow < rules.min_cents;
  const fixedPack = rules.min_cents === rules.max_cents; // an older API: one pack size only

  if (blocked && !credits.paused_reason) {
    return (
      <p className="text-[11.5px]" style={{ color: MUTED }}>
        You've bought the most credits allowed this month. Ask your managing director if you need more.
      </p>
    );
  }

  let hint = "";
  if (typed.trim() && !valid) {
    if (!Number.isFinite(amount) || amount < rules.min_cents) hint = `The smallest amount is ${aud(rules.min_cents)}.`;
    else if (amount > maxNow) hint = maxNow < rules.max_cents ? `You can buy up to ${aud(maxNow)} more this month.` : `The most at one time is ${aud(maxNow)}.`;
    else hint = "Choose a whole-dollar amount.";
  }

  return (
    <div className="space-y-2">
      {!fixedPack && (
        <div role="group" aria-label="Amount" className="flex flex-wrap items-center gap-1.5">
          {quick.map((c) => {
            const on = !typed.trim() && cents === c;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() => { setCents(c); setTyped(""); }}
                disabled={blocked || starting}
                className={`rounded-full border font-semibold tabular-nums transition-colors disabled:opacity-40 ${compact ? "h-7 px-2.5 text-[11.5px]" : "h-8 px-3 text-[12.5px]"}`}
                style={{
                  borderColor: on ? "transparent" : BORDER,
                  background: on ? "var(--cc-brand-purple-soft)" : "transparent",
                  color: on ? "var(--cc-brand-purple)" : TEXT,
                }}
              >
                {aud(c)}
              </button>
            );
          })}
          <label className={`flex items-center gap-1 rounded-full border px-2.5 ${compact ? "h-7" : "h-8"}`} style={{ borderColor: typed.trim() ? "var(--cc-brand-purple)" : BORDER }}>
            <span className="text-[12px]" style={{ color: MUTED }}>Other $</span>
            <input
              inputMode="numeric"
              aria-label="Another amount in dollars"
              value={typed}
              onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
              disabled={blocked || starting}
              placeholder={String(rules.min_cents / 100)}
              className="w-12 bg-transparent text-[12.5px] font-semibold tabular-nums outline-none"
              style={{ color: TEXT }}
            />
          </label>
        </div>
      )}

      <p className="text-[12px] tabular-nums" style={{ color: hint ? "var(--cc-danger-text)" : MUTED }} aria-live="polite">
        {hint || (valid ? `${aud(amount, { gst: rules.gst_added })} buys ${creditCount.toLocaleString("en-AU")} credits.` : "")}
      </p>

      <button
        type="button"
        onClick={() => valid && void buy(amount)}
        disabled={starting || blocked || !valid}
        className={`flex items-center justify-center rounded-lg font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-40 ${compact ? "h-8 px-3 text-[12px]" : "h-9 px-4 text-[12.5px]"}`}
        style={{ background: CTA }}
      >
        {starting ? "Opening checkout..." : valid ? `Buy ${creditCount.toLocaleString("en-AU")} credits` : "Buy credits"}
      </button>
      {!compact && rules.monthly_limit_cents > 0 && (
        <p className="text-[11.5px]" style={{ color: MUTED }}>
          $1 buys {Math.floor(rules.credits_per_dollar).toLocaleString("en-AU")} credits.
          From {aud(rules.min_cents)} up to {aud(rules.max_cents)} at a time, and {aud(rules.monthly_limit_cents)} a month each
          {rules.spent_this_month_cents > 0 ? ` (${aud(rules.left_this_month_cents)} left this month)` : ""}.
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11.5px]" style={{ color: "var(--cc-danger-text)" }}>
          {error}
        </p>
      )}
    </div>
  );
}

/** One line under the composer: what's left and when it renews. */
export function CreditsLine({ credits, onOpenDetails }: { credits: QuillCredits | null; onOpenDetails: () => void }) {
  if (!credits) return null;
  const low = credits.remaining <= Math.max(20, credits.allowance * 0.1);
  return (
    <button
      type="button"
      onClick={onOpenDetails}
      className="text-[11px] hover:underline"
      style={{ color: low ? "var(--cc-danger-text)" : MUTED, fontWeight: low ? 600 : undefined }}
      title="See your Quill credits"
    >
      {credits.remaining.toLocaleString("en-AU")} credits left, renews {renewsLabel(credits.renews_on)}
    </button>
  );
}

/** Shown in place of an answer when the person has run out. */
export function OutOfCredits({ credits }: { credits: QuillCredits | null }) {
  if (!credits) return null;
  if (credits.paused_reason) return null;
  return (
    <div className="space-y-2">
      <p className="text-[12px]" style={{ color: MUTED }}>
        Your {credits.allowance} monthly credits come back on {renewsLabel(credits.renews_on)}. Bought credits are used
        after your monthly ones and last 12 months.
      </p>
      <BuyCredits credits={credits} compact />
    </div>
  );
}

/** The Credits section in Quill's settings. */
export function CreditsSection({
  credits,
  isDirector,
  justAdded,
}: {
  credits: QuillCredits | null;
  isDirector: boolean;
  justAdded: boolean;
}) {
  if (!credits) {
    return (
      <p className="py-3 text-[12.5px]" style={{ color: MUTED }}>
        Your credits couldn't be loaded right now.
      </p>
    );
  }
  const used = Math.min(credits.allowance_used, credits.allowance);
  const pct = credits.allowance ? Math.round((used / credits.allowance) * 100) : 0;
  return (
    <div className="space-y-4 py-3">
      {justAdded && (
        <p role="status" className="text-[12.5px] font-semibold" style={{ color: "var(--cc-success-text, var(--cc-text))" }}>
          Thanks. Your credits are added as soon as the payment clears, usually within a minute.
        </p>
      )}
      {credits.paused_reason && (
        <p role="alert" className="text-[12.5px] font-semibold" style={{ color: "var(--cc-danger-text)" }}>
          {credits.paused_reason}
        </p>
      )}
      <div>
        <p className="flex items-baseline gap-2">
          <span className="text-[22px] font-semibold tabular-nums" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>
            {credits.remaining.toLocaleString("en-AU")}
          </span>
          <span className="text-[12.5px]" style={{ color: MUTED }}>
            credits left
          </span>
        </p>
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
          style={{ background: "var(--cc-soft)" }}
          role="meter"
          aria-valuemin={0}
          aria-valuemax={credits.allowance}
          aria-valuenow={Math.round(used)}
          aria-label="Monthly credits used"
        >
          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct >= 90 ? "var(--cc-danger-text)" : LINK }} />
        </div>
        <p className="mt-1.5 text-[12px]" style={{ color: MUTED }}>
          {Math.round(used).toLocaleString("en-AU")} of {credits.allowance.toLocaleString("en-AU")} monthly credits used.
          Renews on {renewsLabel(credits.renews_on)}.
          {credits.topup_balance > 0 && ` Plus ${credits.topup_balance.toLocaleString("en-AU")} bought credits.`}
        </p>
      </div>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 border-t pt-3 text-[12px]" style={{ borderColor: BORDER }}>
        <dt style={{ color: MUTED }}>A quick question</dt>
        <dd className="text-right tabular-nums" style={{ color: TEXT }}>about 1 credit</dd>
        <dt style={{ color: MUTED }}>A question across several areas</dt>
        <dd className="text-right tabular-nums" style={{ color: TEXT }}>1 to 2 credits</dd>
        <dt style={{ color: MUTED }}>A drafted report or template</dt>
        <dd className="text-right tabular-nums" style={{ color: TEXT }}>2 to 5 credits</dd>
        {isDirector && (
          <>
            <dt style={{ color: MUTED }}>Your organisation this month</dt>
            <dd className="text-right tabular-nums" style={{ color: TEXT }}>
              {Math.round(credits.org_used).toLocaleString("en-AU")} of {credits.org_allowance.toLocaleString("en-AU")}
            </dd>
          </>
        )}
      </dl>

      <div className="border-t pt-3" style={{ borderColor: BORDER }}>
        <p className="mb-2 text-[12px]" style={{ color: MUTED }}>
          Can't wait for the renewal? Buy more for any amount, paid by card through Stripe and invoiced to your
          organisation. The credits are yours, used after your monthly ones and kept for 12 months.
        </p>
        <BuyCredits credits={credits} />
      </div>
    </div>
  );
}
