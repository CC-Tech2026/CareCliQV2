import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  data: {
    services: [
      { id: "s-1", name: "Psychotherapy", kind: "session", default_minutes: 60, funding_source: "ndis", ndis_item_number: "15_043", price_cents: 19399, is_active: true, sort_order: 1 },
      { id: "s-2", name: "Old program", kind: "group", default_minutes: 90, is_active: false, sort_order: 2 },
    ],
    suggestions: [
      { name: "Psychotherapy", kind: "session", default_minutes: 60 },
      { name: "Counselling", kind: "counselling", default_minutes: 60 },
      { name: "Clinical supervision", kind: "supervision", default_minutes: 60 },
    ],
  },
  toast: vi.fn(),
}));
vi.mock("@/hooks/useOrgQuery", () => ({
  useOrgQuery: () => ({ data: state.data, isLoading: false, isError: false }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: state.toast }) }));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn(async () => undefined) }),
}));
vi.mock("@/lib/api-fetch", () => ({
  apiFetch: vi.fn(async () => ({ ok: true, json: async () => ({ added: [] }) })),
}));

import { apiFetch } from "@/lib/api-fetch";
import { ServicesSection } from "./ServicesSection";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("lists the provider's services with length, funding, item and price", () => {
  render(<ServicesSection />);
  expect(screen.getByText("Psychotherapy")).toBeTruthy();
  expect(screen.getByText(/60 min · NDIS · NDIS 15_043 · \$193\.99/)).toBeTruthy();
  // Archived ones are folded away.
  expect(screen.queryByText("Old program")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show 1" }));
  expect(screen.getByText("Old program")).toBeTruthy();
});

it("suggests only services not already on the list, and adds the ticked ones together", async () => {
  render(<ServicesSection />);
  expect(screen.queryByLabelText(/^Psychotherapy/)).toBeNull();
  fireEvent.click(screen.getByLabelText(/^Counselling/));
  fireEvent.click(screen.getByLabelText(/^Clinical supervision/));
  fireEvent.click(screen.getByRole("button", { name: "Add 2 services" }));
  await waitFor(() =>
    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      "/api/organization/services/bulk",
      expect.objectContaining({ method: "POST" }),
    ),
  );
  const body = JSON.parse(vi.mocked(apiFetch).mock.calls[0][1]!.body as string);
  expect(body.services.map((s: { name: string }) => s.name)).toEqual(["Counselling", "Clinical supervision"]);
});

it("archives a service rather than deleting it", async () => {
  render(<ServicesSection />);
  fireEvent.click(screen.getByRole("button", { name: "Archive Psychotherapy" }));
  await waitFor(() =>
    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      "/api/organization/services/s-1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ is_active: false }) }),
    ),
  );
});

it("adds a service with its price in cents and blocks a bad length", async () => {
  render(<ServicesSection />);
  fireEvent.click(screen.getByRole("button", { name: "Add a service" }));
  const panel = await screen.findByRole("dialog");
  fireEvent.change(within(panel).getByLabelText("Name"), { target: { value: "Continence assessment" } });
  fireEvent.change(within(panel).getByLabelText("Usual length"), { target: { value: "2" } });
  expect((within(panel).getByRole("button", { name: "Add service" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(within(panel).getByLabelText("Usual length"), { target: { value: "90" } });
  fireEvent.change(within(panel).getByLabelText("Price"), { target: { value: "214.41" } });
  fireEvent.click(within(panel).getByRole("button", { name: "Add service" }));
  await waitFor(() => expect(vi.mocked(apiFetch)).toHaveBeenCalled());
  const [url, init] = vi.mocked(apiFetch).mock.calls[0];
  expect(url).toBe("/api/organization/services");
  expect(JSON.parse(init!.body as string)).toMatchObject({ name: "Continence assessment", default_minutes: 90, price_cents: 21441 });
});
