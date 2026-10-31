import { describe, expect, it } from "vitest";
import { computeDesktopScale, DESKTOP_DESIGN_WIDTH_PX } from "./desktopScale";

describe("computeDesktopScale", () => {
  it("does not scale phone layouts", () => {
    expect(computeDesktopScale(390, true)).toBe(1);
  });

  it("lets desktop and tablet pages re-flow at their real width", () => {
    expect(computeDesktopScale(1920, false)).toBe(1);
    expect(computeDesktopScale(1280, false)).toBe(1);
    expect(computeDesktopScale(1024, false, true)).toBe(1);
    expect(computeDesktopScale(DESKTOP_DESIGN_WIDTH_PX, false)).toBe(1);
  });

  it("scales only desktop windows narrower than the smallest layout", () => {
    expect(computeDesktopScale(384, false)).toBe(0.5);
    expect(computeDesktopScale(576, false)).toBe(0.75);
  });
});
