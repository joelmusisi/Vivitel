import React, { useEffect, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../components/ui";
import { colors } from "../theme/platform";

/** [open tab, other tabs] */
const ICONS: Record<string, [IconName, IconName]> = {
  Home: ["view-dashboard", "view-dashboard-outline"],
  Map: ["map-marker-radius", "map-marker-radius-outline"],
  Assets: ["truck", "truck-outline"],
  Alerts: ["bell", "bell-outline"],
  Profile: ["account-circle", "account-circle-outline"]
};

/** Bottom navigation: five equal tabs, the open one in green with a tinted pill behind its icon. */
export default function TabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // Otherwise the bar rides up on top of the keyboard while searching.
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  if (keyboardOpen) return null;

  return (
    <View accessibilityRole="tablist" style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      {state.routes.map((route, index) => {
        const { options } = descriptors[route.key];
        const label = options.title ?? route.name;
        const focused = state.index === index;
        const tint = focused ? colors.accent : colors.textMuted;
        const [open, closed] = ICONS[route.name] ?? ICONS.Home;
        const badge = options.tabBarBadge;

        const onPress = () => {
          const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
        };

        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
            onPress={onPress}
            onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
            style={styles.item}
          >
            <View style={[styles.pill, focused && styles.pillOpen]}>
              <Icon name={focused ? open : closed} size={24} color={tint} />
              {badge !== undefined && badge !== null ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{String(badge)}</Text>
                </View>
              ) : null}
            </View>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.label, { color: tint }, focused && styles.labelOpen]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 8,
    paddingHorizontal: 4
  },
  item: { flex: 1, minHeight: 48, alignItems: "center" },
  pill: { width: 56, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  pillOpen: { backgroundColor: colors.accentSoft },
  label: { fontSize: 12, fontWeight: "500", marginTop: 3 },
  labelOpen: { fontWeight: "700" },
  badge: {
    position: "absolute",
    top: -2,
    right: 8,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    backgroundColor: colors.danger,
    alignItems: "center",
    justifyContent: "center"
  },
  badgeText: { color: colors.onDark, fontSize: 10, fontWeight: "700" }
});
