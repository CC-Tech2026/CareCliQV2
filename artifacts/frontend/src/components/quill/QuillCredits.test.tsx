import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { QuillCredits } from "@/services/chatboxService";

const startQuillTopUp = vi.fn();
vi.mock("@/services/chatboxService", () => ({
  startQuillTopUp: (...args: unknown[]) => startQuillTopUp(...args),
}));

import { CreditsSection } from "./QuillCredits";

afterEach(() => {
  cleanup();
  startQuillTopUp.mockReset();
});

function credits(over: Partial<QuillCredits> = {}): QuillCredits {
  return {
    period_start: "2026-12-01",
    renews_on: "2027-01-01",
    allowance: 1000,
    allowance_used: 1000,
    allowance_left: 0,
    org_allowance: 8000,
    org_used: 3000,
    topup_balance: 0,
    remaining: 0,
    can_ask: false,
    paused_reason: null,
    pack: { credits: 1500, price_cents: 500, currency: "aud", gst_added: true },
    packs_left_this_month: 5,
    topup: {
      credits_per_dollar: 300,
      min_cents: 500,
      max_cents: 10000,
      step_cents: 100,
      monthly_limit_cents: 20000,
      spent_this_month_cents: 0,
      left_this_month_cents: 20000,
      currency: "aud",
      gst_added: true,
    },
    ...over,
  };
}

describe("buying Quill credits", () => {
  it("shows what the chosen amount buys and sends that amount", async () => {
    startQuillTopUp.mockResolvedValue("https://checkout.test/x");
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, assign, pathname: "/hub", search: "" }, writable: true });
    render(<CreditsSection credits={credits()} isDirector={false} justAdded={false} />);
    // A$20 is picked to start with.
    expect(screen.getByText("$20 + GST buys 6,000 credits.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "$50" }));
    expect(screen.getByText("$50 + GST buys 15,000 credits.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Buy 15,000 credits" }));
    await waitFor(() => expect(startQuillTopUp).toHaveBeenCalledWith("/hub", 5000));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.test/x"));
  });

  it("takes another whole-dollar amount and explains one that won't work", () => {
    render(<CreditsSection credits={credits()} isDirector={false} justAdded={false} />);
    const other = screen.getByRole("textbox", { name: "Another amount in dollars" });
    fireEvent.change(other, { target: { value: "35" } });
    expect(screen.getByText("$35 + GST buys 10,500 credits.")).toBeTruthy();
    fireEvent.change(other, { target: { value: "3" } });
    expect(screen.getByText("The smallest amount is $5.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Buy credits" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps to what's left this month", () => {
    const c = credits();
    render(
      <CreditsSection
        credits={{ ...c, topup: { ...c.topup!, spent_this_month_cents: 18000, left_this_month_cents: 2000 } }}
        isDirector={false}
        justAdded={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "$50" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Another amount in dollars" }), { target: { value: "30" } });
    expect(screen.getByText("You can buy up to $20 more this month.")).toBeTruthy();
  });

  it("says so when the month's limit is reached", () => {
    const c = credits();
    render(
      <CreditsSection
        credits={{ ...c, topup: { ...c.topup!, spent_this_month_cents: 20000, left_this_month_cents: 0 } }}
        isDirector={false}
        justAdded={false}
      />,
    );
    expect(screen.getByText(/most credits allowed this month/)).toBeTruthy();
  });

  it("still offers one pack against an older server", () => {
    render(<CreditsSection credits={credits({ topup: undefined })} isDirector={false} justAdded={false} />);
    expect(screen.getByRole("button", { name: "Buy 1,500 credits" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Another amount in dollars" })).toBeNull();
  });
});
