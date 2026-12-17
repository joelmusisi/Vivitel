import React, { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import type { FleetAsset } from "../api/fleet";
import { assetLabel, fetchSiteFleet } from "../api/liveTracking";
import { EmptyState, Field, Icon, IconTile, Loading, Notice } from "../components/ui";
import { useSiteData } from "../hooks/useSiteData";
import { cardElevation, colors, GUTTER, isIOS, radius } from "../theme/platform";
import { FLEET_STATUS, fleetStatusOf } from "../utils/assetStatus";

function assetSubtitle(asset: FleetAsset): string {
  const parts = [
    String(asset.site ?? "").trim(),
    String(asset.imei ?? "").trim()
  ].filter(Boolean);
  return parts.join(" · ");
}

export default function AssetsScreen() {
  const { data, loading, refreshing, error, reload } = useSiteData(fetchSiteFleet, "Could not load assets.", 60_000);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const vehicles = data?.vehicles ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return vehicles;
    return vehicles.filter(({ asset, status }) =>
      [
        asset.registration,
        asset.assetDescription,
        asset.assetId,
        asset.id,
        asset.site,
        asset.imei,
        FLEET_STATUS[fleetStatusOf(status)].label
      ]
        .map((value) => String(value ?? "").toLowerCase())
        .join(" ")
        .includes(q)
    );
  }, [data, query]);

  return (
    <View style={styles.root}>
      <View style={styles.top}>
        <Field
          icon="magnify"
          placeholder="Search registration, site or IMEI"
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          style={styles.search}
          trailing={
            query ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={12} onPress={() => setQuery("")}>
                <Icon name="close-circle" size={20} color={colors.textFaint} />
              </Pressable>
            ) : undefined
          }
        />
        {!data ? null : (
          <Text style={styles.count}>
            {filtered.length} {filtered.length === 1 ? "asset" : "assets"}
          </Text>
        )}
        {error ? <Notice kind="error" style={styles.notice}>{error}</Notice> : null}
      </View>

      <FlatList
        data={filtered}
        keyExtractor={({ asset }, index) => String(asset.assetId ?? asset.id ?? index)}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void reload()} tintColor={colors.accent} colors={[colors.accent]} />
        }
        ListEmptyComponent={
          loading ? (
            <Loading label="Loading assets…" />
          ) : error ? undefined : (
            <EmptyState
              icon={query ? "magnify" : "truck-outline"}
              title={query ? "No matches" : "No assets"}
              text={query ? "Try another registration, site or IMEI." : "There are no assets at this site yet."}
            />
          )
        }
        renderItem={({ item }) => {
          const status = FLEET_STATUS[fleetStatusOf(item.status)];
          const subtitle = assetSubtitle(item.asset);
          return (
            <View style={[styles.row, cardElevation]}>
              <IconTile name="truck-outline" />
              <View style={styles.rowText}>
                <Text numberOfLines={1} style={styles.rowTitle}>{assetLabel(item.asset)}</Text>
                {subtitle ? <Text numberOfLines={1} style={styles.rowSub}>{subtitle}</Text> : null}
              </View>
              <View style={[styles.status, { backgroundColor: status.tint }]}>
                <Text style={[styles.statusText, { color: status.ink }]}>{status.label}</Text>
              </View>
            </View>
          );
        }}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={isIOS ? "interactive" : "on-drag"}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  top: { paddingHorizontal: GUTTER, paddingTop: GUTTER },
  search: { backgroundColor: colors.surface },
  count: { color: colors.textMuted, fontSize: 13, marginTop: 12 },
  notice: { marginTop: 12, marginBottom: 0 },
  list: { flexGrow: 1, paddingHorizontal: GUTTER, paddingTop: 10, paddingBottom: 24 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    padding: 14,
    marginBottom: 10
  },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.text, fontWeight: "700", fontSize: 16 },
  rowSub: { color: colors.textMuted, marginTop: 3, fontSize: 13 },
  status: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5 },
  statusText: { fontSize: 12, fontWeight: "700" }
});
