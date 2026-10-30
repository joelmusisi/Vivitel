import { describe, expect, it } from "vitest";
import { forwardedCoverageSpans } from "./api";

const H = 3_600_000;

describe("forwardedCoverageSpans", () => {
  const to = Date.now() - H;
  const from = to - 7 * 24 * H;

  it("uses the store only when forwarding started before the window and is still arriving", () => {
    expect(forwardedCoverageSpans({ "21": { firstMs: from - H, lastMs: Date.now() } }, 21, from, to)).toBe(true);
  });

  it("falls back when forwarding started inside the window", () => {
    expect(forwardedCoverageSpans({ "21": { firstMs: from + 24 * H, lastMs: Date.now() } }, 21, from, to)).toBe(false);
  });

  it("falls back when forwarded data stopped arriving", () => {
    expect(forwardedCoverageSpans({ "21": { firstMs: from - H, lastMs: to - 12 * H } }, 21, from, to)).toBe(false);
  });

  it("falls back for unknown or empty devices", () => {
    expect(forwardedCoverageSpans({}, 21, from, to)).toBe(false);
    expect(forwardedCoverageSpans({ "21": { firstMs: null, lastMs: null } }, 21, from, to)).toBe(false);
  });
});
