import { expect, it, vi } from "vitest";
import { CalendarDays, Users, Wallet, ShieldCheck } from "lucide-react";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { role: "support_coordinator" } }) }));

import { forProvider } from "./AppLayout";

const items = [
  { href: "/team", label: "Workers", icon: Users },
  { href: "/coordinator/rostering", label: "Schedule", icon: CalendarDays },
  { href: "/payroll", label: "Payroll", icon: Wallet },
  { href: "/compliance", label: "Quality & Compliance", icon: ShieldCheck },
];

it("keeps the coordinator's menu as it is with support workers", () => {
  expect(forProvider(items, true)).toBe(items);
});

it("drops the schedule and payroll and calls the staff list Team without support workers", () => {
  const out = forProvider(items, false);
  expect(out.map((i) => i.href)).toEqual(["/team", "/compliance"]);
  expect(out[0].label).toBe("Team");
});
