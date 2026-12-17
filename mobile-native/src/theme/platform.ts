import { Platform, type PressableProps, type ViewStyle } from "react-native";

/**
 * VIVI Mobile palette, matching the website: slate header, white cards on a light page, VIVI green.
 * Screens should take every colour from here.
 */
export const colors = {
  page: "#F1F4F7",
  surface: "#FFFFFF",
  field: "#F4F6F9",
  border: "#E1E7EE",
  header: "#2B3646",
  text: "#0F172A",
  textMuted: "#55637A",
  textFaint: "#7A8699",
  onDark: "#FFFFFF",
  onDarkMuted: "#C3CDDA",
  accent: "#3A8210",
  accentSoft: "#E9F5DF",
  lime: "#8FDC1A",
  danger: "#C62828",
  dangerSoft: "#FDECEC",
  warning: "#8A5300",
  warningSoft: "#FFF4DC",
  info: "#1D5FBF",
  infoSoft: "#E6F0FC"
} as const;

export const radius = { field: 14, card: 18, pill: 999 } as const;
/** Left/right margin shared by every screen, so headers, cards and lists line up. */
export const GUTTER = 16;

export const isIOS = Platform.OS === "ios";

/** Press feedback per platform convention: Material ripple on Android, opacity dim on iOS. */
export const pressFeedback: Pick<PressableProps, "android_ripple"> = isIOS
  ? {}
  : { android_ripple: { color: "rgba(15, 23, 42, 0.08)", borderless: false } };

export const pressedStyle = (pressed: boolean): ViewStyle | null =>
  isIOS && pressed ? { opacity: 0.6 } : null;

export const cardElevation: ViewStyle =
  Platform.select<ViewStyle>({
    ios: { shadowColor: "#0F172A", shadowOpacity: 0.07, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
    default: { elevation: 2 }
  }) ?? {};

/** Controls that float over the map need a stronger lift. */
export const floatElevation: ViewStyle =
  Platform.select<ViewStyle>({
    ios: { shadowColor: "#0F172A", shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
    default: { elevation: 5 }
  }) ?? {};
