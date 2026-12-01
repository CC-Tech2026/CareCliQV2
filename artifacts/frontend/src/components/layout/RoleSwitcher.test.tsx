import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const switchRole = vi.fn();
let authUser: Record<string, unknown> | null = null;

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: authUser, switchRole }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { RoleSwitchList, roleName } from "./RoleSwitcher";

describe("RoleSwitchList", () => {
  beforeEach(() => {
    switchRole.mockReset();
  });
  afterEach(() => cleanup());

  it("shows nothing for someone with one role", () => {
    authUser = { id: "u", role: "managing_director", roles: ["managing_director"] };
    const { container } = render(<RoleSwitchList />);
    expect(container.innerHTML).toBe("");
  });

  it("lists every role, marks the current one and uses the practice's names", () => {
    authUser = {
      id: "u",
      role: "managing_director",
      roles: ["managing_director", "support_coordinator", "practice_admin"],
      role_names: { support_coordinator: "PBS practitioner", practice_admin: "Client Services Officer" },
    };
    render(<RoleSwitchList />);
    expect(screen.getByRole("group", { name: "Working as" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Managing director/ }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: /PBS practitioner/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Client Services Officer/ })).toBeTruthy();
  });

  it("switches and opens the new role's home page", async () => {
    authUser = { id: "u", role: "managing_director", roles: ["managing_director", "practice_admin"] };
    switchRole.mockResolvedValue({ role: "practice_admin" });
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, assign }, writable: true });
    const onDone = vi.fn();
    render(<RoleSwitchList onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: /Practice coordinator/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/office"));
    expect(switchRole).toHaveBeenCalledWith("practice_admin");
    expect(onDone).toHaveBeenCalled();
  });

  it("does nothing when the current role is clicked", () => {
    authUser = { id: "u", role: "managing_director", roles: ["managing_director", "practice_admin"] };
    render(<RoleSwitchList />);
    fireEvent.click(screen.getByRole("button", { name: /Managing director/ }));
    expect(switchRole).not.toHaveBeenCalled();
  });
});

describe("roleName", () => {
  it("falls back to the standard names", () => {
    expect(roleName({ role: "support_worker" } as never, "support_coordinator")).toBe("Support coordinator");
  });
});
