import React from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { fetchRecentAlertGroups, type FleetAlert } from "../api/alerts";
import { EmptyState, IconTile, Loading, Notice, type IconName } from "../components/ui";
import { useSiteData } from "../hooks/useSiteData";
import { cardElevation, colors, GUTTER, radius } from "../theme/platform";

const timeLabel = (atMs: number) =>
  new Date(atMs).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

const SEVERITY: Record<FleetAlert["severity"], { icon: IconName; color: string; tint: string }> = {
  info: { icon: "information-outline", color: colors.info, tint: colors.infoSoft },
  warning: { icon: "alert-outline", color: colors.warning, tint: colors.warningSoft },
  critical: { icon: "alert-octagon-outline", color: colors.danger, tint: colors.dangerSoft }
};

const fetchLastWeek = (siteName: string) => fetchRecentAlertGroups(7, siteName);

export default function AlertsScreen() {
  const { data, loading, refreshing, error, reload } = useSiteData(fetchLastWeek, "Could not load vehicle alerts.", 60_000);
  const groups = data?.groups ?? [];
  const total = groups.reduce((sum, group) => sum + group.alerts.length, 0);

  const firstLoad = loading && !data;

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void reload()} tintColor={colors.accent} colors={[colors.accent]} />
      }
    >
      <Text style={styles.subtitle}>
        Last 7 days{!data ? "" : ` · ${total} event${total === 1 ? "" : "s"}`}
      </Text>

      {firstLoad ? <Loading label="Loading vehicle alerts…" /> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {data?.degraded ? <Notice kind="warning">Some live tracker data may be delayed.</Notice> : null}

      {data && !error && groups.length === 0 ? (
        data.hasDevices ? (
          <EmptyState icon="bell-check-outline" title="All clear" text="No vehicle events were recorded in the last 7 days." />
        ) : (
          <EmptyState icon="access-point-off" title="No live vehicles" text="There are no connected trackers for this site." />
        )
      ) : null}

      {groups.map((group) => (
        <View key={group.dayKey} style={styles.group}>
          <Text accessibilityRole="header" style={styles.day}>{group.dayLabel}</Text>
          <View style={[styles.card, cardElevation]}>
            {group.alerts.map((alert, index) => {
              const look = SEVERITY[alert.severity];
              return (
                <View key={alert.id} style={[styles.row, index > 0 && styles.divider]}>
                  <IconTile name={look.icon} color={look.color} tint={look.tint} />
                  <View style={styles.rowText}>
                    <Text numberOfLines={2} style={styles.rowTitle}>{alert.label}</Text>
                    <Text numberOfLines={1} style={styles.rowSub}>{alert.asset}</Text>
                  </View>
                  <Text style={styles.time}>{timeLabel(alert.atMs)}</Text>
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  content: { padding: GUTTER, paddingBottom: 28 },
  subtitle: { color: colors.textMuted, fontSize: 14, marginBottom: 14 },
  group: { marginBottom: 20 },
  day: { color: colors.text, fontSize: 15, fontWeight: "700", marginBottom: 8 },
  card: { backgroundColor: colors.surface, borderRadius: radius.card },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.text, fontSize: 15, fontWeight: "600" },
  rowSub: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  time: { color: colors.textMuted, fontSize: 13, fontVariant: ["tabular-nums"] }
});
