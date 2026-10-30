import { shouldUsePhoneMode } from "./phoneMode";

/**
 * Desktop and tablet pages lay out at the real window width down to this size,
 * so they re-flow with the screen. Only a narrower desktop window is scaled down
 * to it; phones use the mobile shell and are never scaled.
 */
export const DESKTOP_DESIGN_WIDTH_PX = 768;

export const computeDesktopScale = (
  viewportWidth: number,
  isPhone: boolean,
  _isTablet = false
): number => {
  if (isPhone) return 1;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 1;
  if (viewportWidth >= DESKTOP_DESIGN_WIDTH_PX) return 1;
  return viewportWidth / DESKTOP_DESIGN_WIDTH_PX;
};

export const isDesktopScaleEnabled = (): boolean => {
  if (typeof window === "undefined") return false;
  return !shouldUsePhoneMode();
};
