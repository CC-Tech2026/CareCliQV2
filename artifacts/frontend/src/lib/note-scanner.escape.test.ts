import { expect, it } from "vitest";
import { buildHighlightedHtml, escapeHtml } from "./note-scanner";

it("escapes everything that could start a tag or leave an attribute", () => {
  expect(escapeHtml(`<img src=x onerror="a">'&`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;&#39;&amp;");
});

it("keeps typed note text and highlight messages inert", () => {
  const text = `ok <script>bad()</script> end`;
  const html = buildHighlightedHtml(text, [
    { start: 3, end: 11, type: "rp", message: `" onmouseover="steal()` } as never,
  ]);
  const el = document.createElement("div");
  el.innerHTML = html;
  expect(el.querySelector("script")).toBeNull();
  const mark = el.querySelector("mark")!;
  expect(mark.getAttribute("onmouseover")).toBeNull();
  expect(mark.getAttribute("title")).toBe(`" onmouseover="steal()`);
  expect(el.textContent).toBe(text);
});
