import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Space the bar takes above the bottom safe-area inset (bar + its margin). */
export const FLOATING_TAB_BAR_HEIGHT = 84;

const INK = "#111827";
const ACTIVE = "#1d6fd8";
const SURFACE = "rgba(232, 246, 252, 0.95)";

/** Tab icons drawn from plain views, so the bar needs no icon package or native rebuild. */
function TabIcon({ name, color }: { name: string; color: string }) {
  if (name === "Home") {
    return (
      <View style={styles.icon}>
        <View style={[styles.homeRoof, { borderBottomColor: color }]} />
        <View style={[styles.homeBody, { backgroundColor: color }]}>
          <View style={styles.homeDoor} />
        </View>
      </View>
    );
  }
  if (name === "Map") {
    return (
      <View style={styles.icon}>
        <View style={[styles.pinHead, { borderColor: color }]}>
          <View style={[styles.pinDot, { backgroundColor: color }]} />
        </View>
        <View style={[styles.pinTip, { borderTopColor: color }]} />
      </View>
    );
  }
  if (name === "Assets") {
    return (
      <View style={styles.icon}>
        <View style={[styles.carRoof, { backgroundColor: color }]} />
        <View style={[styles.carBody, { backgroundColor: color }]} />
        <View style={styles.carWheels}>
          <View style={[styles.carWheel, { backgroundColor: color }]} />
          <View style={[styles.carWheel, { backgroundColor: color }]} />
        </View>
      </View>
    );
  }
  if (name === "Alerts") {
    return (
      <View style={styles.icon}>
        <View style={[styles.bellDome, { backgroundColor: color }]} />
        <View style={[styles.bellRim, { backgroundColor: color }]} />
        <View style={[styles.bellClapper, { backgroundColor: color }]} />
      </View>
    );
  }
  return (
    <View style={styles.icon}>
      <View style={[styles.personHead, { backgroundColor: color }]} />
      <View style={[styles.personBody, { backgroundColor: color }]} />
    </View>
  );
}

/**
 * Floating, rounded bottom navigation: icon over label, the open tab in a tinted box with a
 * short bar under it. On the map it floats over the map; on other tabs it sits below the page.
 */
export default function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const onMap = state.routes[state.index]?.name === "Map";

  return (
    <View
      style={[onMap ? styles.wrapFloating : styles.wrapDocked, { paddingBottom: Math.max(insets.bottom, 10) }]}
      pointerEvents="box-none"
    >
      <View style={styles.bar}>
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key];
          const label =
            typeof options.tabBarLabel === "string" ? options.tabBarLabel : options.title ?? route.name;
          const focused = state.index === index;
          const color = focused ? ACTIVE : INK;
          const badge = options.tabBarBadge;

          const onPress = () => {
            const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
          };

          return (
            <Pressable
              key={route.key}
              accessibilityRole="button"
              accessibilityState={focused ? { selected: true } : {}}
              accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
              onPress={onPress}
              onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
              style={styles.item}
            >
              <View style={[styles.itemBox, focused && styles.itemBoxActive]}>
                <TabIcon name={route.name} color={color} />
                <Text numberOfLines={1} style={[styles.label, { color }, focused && styles.labelActive]}>
                  {label}
                </Text>
                {badge !== undefined && badge !== null ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{String(badge)}</Text>
                  </View>
                ) : null}
              </View>
              <View style={[styles.indicator, focused && styles.indicatorActive]} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapFloating: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 10, paddingTop: 6 },
  wrapDocked: { backgroundColor: "#0b1220", paddingHorizontal: 10, paddingTop: 6 },
  bar: {
    flexDirection: "row",
    alignItems: "stretch",
    backgroundColor: SURFACE,
    borderRadius: 22,
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 4,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.9)",
    shadowColor: "#0f172a",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8
  },
  item: { flex: 1, alignItems: "center" },
  itemBox: {
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 2,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "transparent"
  },
  itemBoxActive: { backgroundColor: "rgba(125, 211, 252, 0.35)", borderColor: "rgba(56, 189, 248, 0.55)" },
  label: { fontSize: 11, fontWeight: "600", marginTop: 3 },
  labelActive: { fontWeight: "800" },
  indicator: { width: 20, height: 3, borderRadius: 2, marginTop: 3, backgroundColor: "transparent" },
  indicatorActive: { backgroundColor: ACTIVE },
  badge: {
    position: "absolute",
    top: 2,
    right: 10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    backgroundColor: "#ef4444",
    alignItems: "center",
    justifyContent: "center"
  },
  badgeText: { color: "#fff", fontSize: 10, fontWeight: "700" },

  icon: { width: 26, height: 22, alignItems: "center", justifyContent: "flex-end" },
  homeRoof: {
    width: 0,
    height: 0,
    borderLeftWidth: 12,
    borderRightWidth: 12,
    borderBottomWidth: 9,
    borderLeftColor: "transparent",
    borderRightColor: "transparent"
  },
  homeBody: {
    width: 17,
    height: 10,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
    alignItems: "center",
    justifyContent: "flex-end"
  },
  homeDoor: { width: 5, height: 6, backgroundColor: SURFACE, borderTopLeftRadius: 1, borderTopRightRadius: 1 },
  pinHead: { width: 16, height: 16, borderRadius: 8, borderWidth: 3, alignItems: "center", justifyContent: "center" },
  pinDot: { width: 4, height: 4, borderRadius: 2 },
  pinTip: {
    width: 0,
    height: 0,
    marginTop: -2,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderTopWidth: 7,
    borderLeftColor: "transparent",
    borderRightColor: "transparent"
  },
  carRoof: { width: 15, height: 6, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  carBody: { width: 24, height: 8, borderRadius: 3 },
  carWheels: { width: 20, flexDirection: "row", justifyContent: "space-between", marginTop: -3 },
  carWheel: { width: 6, height: 6, borderRadius: 3, borderWidth: 1, borderColor: SURFACE },
  bellDome: { width: 15, height: 13, borderTopLeftRadius: 8, borderTopRightRadius: 8 },
  bellRim: { width: 21, height: 3, borderRadius: 2 },
  bellClapper: { width: 5, height: 3, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
  personHead: { width: 9, height: 9, borderRadius: 5, marginBottom: 1 },
  personBody: { width: 19, height: 10, borderTopLeftRadius: 10, borderTopRightRadius: 10 }
});
