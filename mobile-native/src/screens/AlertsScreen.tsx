import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { fetchRecentAlertGroups, type AlertDayGroup } from "../api/alerts";
import { useAuth } from "../context/AuthContext";

const timeLabel = (atMs: number) =>
  new Date(atMs).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });

const severityColor = {
  info: "#38bdf8",
  warning: "#f59e0b",
  critical: "#ef4444"
} as const;

export default function AlertsScreen() {
  const { siteName, tenantId } = useAuth();
  const [groups, setGroups] = useState<AlertDayGroup[]>([]);
  const [hasDevices, setHasDevices] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const result = await fetchRecentAlertGroups(7, siteName);
      setGroups(result.groups);
      setHasDevices(result.hasDevices);
      setDegraded(result.degraded);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not load vehicle alerts.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [siteName]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), 60000);
    return () => clearInterval(timer);
  }, [load, tenantId]);

  const total = groups.reduce((sum, group) => sum + group.alerts.length, 0);

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor="#38bdf8" />
      }
    >
      <Text style={styles.title}>Alerts</Text>
      <Text style={styles.subtitle}>
        {siteName || "All sites"} · last 7 days · {loading ? "…" : `${total} event${total === 1 ? "" : "s"}`}
      </Text>

      {loading && groups.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color="#38bdf8" />
          <Text style={styles.muted}>Loading vehicle alerts…</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {degraded ? <Text style={styles.notice}>Some live tracker data may be delayed.</Text> : null}

      {!loading && !error && !hasDevices ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No live vehicles found</Text>
          <Text style={styles.muted}>There are no connected trackers for this site to check.</Text>
        </View>
      ) : null}
      {!loading && !error && hasDevices && groups.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>All clear</Text>
          <Text style={styles.muted}>No vehicle events were recorded in the last 7 days.</Text>
        </View>
      ) : null}

      {groups.map((group) => (
        <View key={group.dayKey} style={styles.group}>
          <Text style={styles.day}>{group.dayLabel}</Text>
          {group.alerts.map((alert) => (
            <View key={alert.id} style={styles.card}>
              <View style={[styles.dot, { backgroundColor: severityColor[alert.severity] }]} />
              <View style={styles.alertBody}>
                <Text style={styles.alertTitle}>{alert.label}</Text>
                <Text style={styles.alertMeta}>{alert.asset}</Text>
                <Text style={styles.alertMeta}>{timeLabel(alert.atMs)}</Text>
              </View>
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1220" },
  content: { padding: 20, paddingBottom: 36 },
  title: { color: "#f8fafc", fontSize: 24, fontWeight: "700" },
  subtitle: { color: "#94a3b8", marginTop: 4, marginBottom: 18 },
  center: { alignItems: "center", gap: 10, padding: 28 },
  muted: { color: "#94a3b8", lineHeight: 20 },
  error: { color: "#f87171", marginBottom: 14 },
  notice: {
    color: "#fbbf24",
    backgroundColor: "#422006",
    borderRadius: 10,
    padding: 12,
    marginBottom: 14
  },
  emptyCard: {
    backgroundColor: "#111827",
    borderWidth: 1,
    borderColor: "#1f2937",
    borderRadius: 14,
    padding: 18,
    gap: 6
  },
  emptyTitle: { color: "#f8fafc", fontWeight: "700", fontSize: 16 },
  group: { marginBottom: 20 },
  day: { color: "#94a3b8", fontSize: 13, fontWeight: "700", marginBottom: 8 },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: "#111827",
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#1f2937"
  },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 5, marginRight: 12 },
  alertBody: { flex: 1 },
  alertTitle: { color: "#f8fafc", fontWeight: "600" },
  alertMeta: { color: "#94a3b8", marginTop: 4, fontSize: 12 }
});
