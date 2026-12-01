import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FilterChips, daysUntil, initialsOf } from "./OfficeKit";

afterEach(() => cleanup());

describe("daysUntil", () => {
  it("counts whole days, past as negative", () => {
    expect(daysUntil("2026-12-01", "2026-12-01")).toBe(0);
    expect(daysUntil("2026-12-31", "2026-12-01")).toBe(30);
    expect(daysUntil("2026-11-20", "2026-12-01")).toBe(-11);
    expect(daysUntil("2026-12-02T03:00:00Z", "2026-12-01")).toBe(1);
  });

  it("is null without a date", () => {
    expect(daysUntil(null, "2026-12-01")).toBeNull();
    expect(daysUntil("not a date", "2026-12-01")).toBeNull();
  });
});

describe("initialsOf", () => {
  it("uses the first and last names", () => {
    expect(initialsOf("Harold Nguyen")).toBe("HN");
    expect(initialsOf("Mary Jane Watson")).toBe("MW");
    expect(initialsOf("Cher")).toBe("C");
    expect(initialsOf("")).toBe("?");
  });
});

describe("FilterChips", () => {
  it("marks the chosen option and reports a new choice", () => {
    const onChange = vi.fn();
    render(
      <FilterChips
        label="Show"
        value="all"
        onChange={onChange}
        options={[
          { value: "all", label: "All", count: 4 },
          { value: "open", label: "Needs a worker", count: 1 },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: /All/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Needs a worker/ }));
    expect(onChange).toHaveBeenCalledWith("open");
  });
});
