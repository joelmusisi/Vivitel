import React from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";
import { fetchSiteFleet } from "../api/liveTracking";
import { Card, Icon, IconTile, Loading, Notice, SectionTitle, type IconName } from "../components/ui";
import { useSiteData } from "../hooks/useSiteData";
import type { MainTabParamList } from "../navigation/types";
import { cardElevation, colors, GUTTER, pressedStyle, pressFeedback, radius } from "../theme/platform";
import { FLEET_STATUS, fleetStatusOf } from "../utils/assetStatus";

const STATUS_KEYS = ["moving", "stopped", "idle", "offline"] as const;

const SHORTCUTS: Array<{ tab: "Map" | "Assets" | "Alerts"; icon: IconName; title: string; text: string }> = [
  { tab: "Map", icon: "map-marker-radius", title: "Live map", text: "See where your vehicles are" },
  { tab: "Assets", icon: "truck", title: "Assets", text: "Search vehicles and equipment" },
  { tab: "Alerts", icon: "bell", title: "Alerts", text: "Events from the last 7 days" }
];

const todayLabel = () =>
  new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export default function HomeScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<MainTabParamList>>();
  const { data, loading, refreshing, error, reload } = useSiteData(fetchSiteFleet, "Could not load fleet status.", 60_000);
  const vehicles = data?.vehicles ?? [];
  const total = vehicles.length;
  const counts = { moving: 0, stopped: 0, idle: 0, offline: 0 };
  for (const vehicle of vehicles) counts[fleetStatusOf(vehicle.status)] += 1;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void reload()} tintColor={colors.accent} colors={[colors.accent]} />
      }
    >
      <Text style={styles.date}>{todayLabel()}</Text>
      {error ? <Notice kind="error">{error}</Notice> : null}

      {data?.degraded && !error ? <Notice kind="warning">Live positions are delayed. Showing the last known status.</Notice> : null}

      {!data ? (
        loading ? <Loading label="Loading fleet status…" /> : null
      ) : (
        <>
          <Card>
            <View style={styles.totalRow}>
              <View>
                <Text style={styles.total}>{total}</Text>
                <Text style={styles.totalLabel}>{total === 1 ? "Vehicle" : "Vehicles"}</Text>
              </View>
              <IconTile name="truck-outline" />
            </View>
            <View style={styles.bar}>
              {STATUS_KEYS.map((key) =>
                counts[key] > 0 ? <View key={key} style={{ flex: counts[key], backgroundColor: FLEET_STATUS[key].color }} /> : null
              )}
            </View>
          </Card>

          <View style={styles.grid}>
            {STATUS_KEYS.map((key) => {
              const status = FLEET_STATUS[key];
              const percent = total === 0 ? 0 : Math.round((counts[key] / total) * 100);
              return (
                <View
                  key={key}
                  accessible
                  accessibilityLabel={`${status.label}: ${counts[key]}, ${percent} percent`}
                  style={[styles.stat, cardElevation]}
                >
                  <View style={styles.statHead}>
                    <View style={[styles.dot, { backgroundColor: status.color }]} />
                    <Text style={styles.statLabel}>{status.label}</Text>
                  </View>
                  <View style={styles.statValues}>
                    <Text style={styles.statValue}>{counts[key]}</Text>
                    <Text style={styles.statPercent}>{percent}%</Text>
                  </View>
                </View>
              );
            })}
          </View>
        </>
      )}

      <SectionTitle>Quick access</SectionTitle>
      <View style={[styles.shortcuts, cardElevation]}>
        {SHORTCUTS.map((item, index) => (
          <Pressable
            key={item.tab}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            {...pressFeedback}
            style={({ pressed }) => [styles.shortcut, index > 0 && styles.divider, pressedStyle(pressed)]}
            onPress={() => navigation.navigate(item.tab)}
          >
            <IconTile name={item.icon} />
            <View style={styles.flex}>
              <Text style={styles.shortcutTitle}>{item.title}</Text>
              <Text style={styles.shortcutText}>{item.text}</Text>
            </View>
            <Icon name="chevron-right" color={colors.textFaint} />
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  content: { padding: GUTTER, paddingBottom: 28 },
  flex: { flex: 1, minWidth: 0 },
  date: { color: colors.textMuted, fontSize: 14, marginBottom: 12 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  total: { color: colors.text, fontSize: 40, lineHeight: 46, fontWeight: "800", fontVariant: ["tabular-nums"] },
  totalLabel: { color: colors.textMuted, fontSize: 14 },
  bar: { flexDirection: "row", gap: 2, height: 10, borderRadius: 5, overflow: "hidden", backgroundColor: colors.field, marginTop: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginBottom: 22 },
  stat: { flexGrow: 1, flexBasis: "45%", backgroundColor: colors.surface, borderRadius: radius.card, padding: 14 },
  statHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  statLabel: { color: colors.textMuted, fontSize: 14, fontWeight: "600" },
  statValues: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginTop: 8 },
  statValue: { color: colors.text, fontSize: 26, fontWeight: "800", fontVariant: ["tabular-nums"] },
  statPercent: { color: colors.textMuted, fontSize: 14, fontVariant: ["tabular-nums"] },
  shortcuts: { backgroundColor: colors.surface, borderRadius: radius.card },
  shortcut: { flexDirection: "row", alignItems: "center", gap: 14, padding: 14 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  shortcutTitle: { color: colors.text, fontSize: 16, fontWeight: "600" },
  shortcutText: { color: colors.textMuted, fontSize: 13, marginTop: 2 }
});
