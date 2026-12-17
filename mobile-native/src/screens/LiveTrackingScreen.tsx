import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, StatusBar, StyleSheet, Text, View, ActivityIndicator } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import MapView, { Marker, type Region } from "react-native-maps";
import TraccarTileMap from "../components/TraccarTileMap";
import {
  DEFAULT_MAP_LAYER,
  MAP_LAYERS,
  type MapLayerId
} from "../config/mapLayers";
import {
  fetchSiteFleet,
  regionForMarkers,
  toLiveMapMarkers,
  type LiveMapMarker
} from "../api/liveTracking";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { assetDotStatusColor, assetDotStatusLabel, type AssetDotStatus } from "../utils/assetStatus";
import { EmptyState, Icon, Notice } from "../components/ui";
import { colors, floatElevation, GUTTER, pressedStyle, pressFeedback, radius } from "../theme/platform";
import { useAuth } from "../context/AuthContext";
import { cameraTargetAfterLoad } from "../utils/mapSelection";

const REFRESH_MS = 30_000;
/** Counters in the top status bar, in display order. */
const STATUS_ORDER: AssetDotStatus[] = ["online", "warning", "stale", "offline"];

export default function LiveTrackingScreen() {
  const { siteName, tenantId } = useAuth();
  const mapRef = useRef<MapView>(null);
  const [markers, setMarkers] = useState<LiveMapMarker[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [degraded, setDegraded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Read inside `load` (a stable callback) without re-creating the refresh timer.
  const selectedIdRef = useRef<string | null>(null);
  const fittedRef = useRef(false);
  const userMovedRef = useRef(false);
  const selectAsset = useCallback((id: string | null) => {
    selectedIdRef.current = id;
    setSelectedId(id);
  }, []);
  const [showList, setShowList] = useState(false);
  const [mapLayer, setMapLayer] = useState<MapLayerId>(DEFAULT_MAP_LAYER);
  // Tapping a counter in the top bar shows only the assets in that state.
  const [statusFilter, setStatusFilter] = useState<AssetDotStatus | null>(null);
  const insets = useSafeAreaInsets();
  const top = insets.top + 10;
  const focused = useIsFocused();

  const statusCounts = useMemo(() => {
    const counts: Record<AssetDotStatus, number> = { online: 0, warning: 0, stale: 0, offline: 0 };
    for (const marker of markers) counts[marker.status] += 1;
    return counts;
  }, [markers]);
  const visibleMarkers = useMemo(
    () => (statusFilter ? markers.filter((marker) => marker.status === statusFilter) : markers),
    [markers, statusFilter]
  );

  const latestRequest = useRef(0);

  const load = useCallback(async (isRefresh = false) => {
    const request = ++latestRequest.current;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const fleet = await fetchSiteFleet(siteName);
      // The site was changed while this was loading: these are the previous site's vehicles.
      if (request !== latestRequest.current) return;
      const result = { markers: toLiveMapMarkers(fleet.vehicles), degraded: fleet.degraded };
      setMarkers(result.markers);
      setDegraded(result.degraded);
      const target = cameraTargetAfterLoad(result.markers, selectedIdRef.current, {
        fitted: fittedRef.current,
        userMoved: userMovedRef.current
      });
      if (target?.kind === "fit") {
        mapRef.current?.animateToRegion(regionForMarkers(result.markers), 450);
        fittedRef.current = true;
      } else if (target?.kind === "follow") {
        // Keep the user's zoom; just track the selected vehicle's new position.
        mapRef.current?.animateCamera(
          { center: { latitude: target.marker.lat, longitude: target.marker.lng } },
          { duration: 350 }
        );
      }
    } catch (err: unknown) {
      if (request !== latestRequest.current) return;
      const message = err instanceof Error ? err.message : "Could not load live positions.";
      setError(message);
    } finally {
      if (request === latestRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [siteName]);

  useEffect(() => {
    // A different site or organisation is a different fleet: fit it from scratch.
    fittedRef.current = false;
    userMovedRef.current = false;
    selectAsset(null);
    setMarkers([]);
    void load();
    const timer = setInterval(() => void load(true), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, selectAsset, tenantId]);

  const selected = useMemo(
    () => markers.find((marker) => marker.id === selectedId) ?? null,
    [markers, selectedId]
  );

  const focusMarker = (marker: LiveMapMarker) => {
    selectAsset(marker.id);
    mapRef.current?.animateToRegion(
      {
        latitude: marker.lat,
        longitude: marker.lng,
        latitudeDelta: 0.04,
        longitudeDelta: 0.04
      },
      350
    );
  };

  const initialRegion = useMemo<Region>(() => regionForMarkers([]), []);

  return (
    <View style={styles.root}>
      <TraccarTileMap
        ref={mapRef}
        style={styles.map}
        layerId={mapLayer}
        initialRegion={initialRegion}
        showsUserLocation={false}
        showsCompass
        loadingEnabled
        onPress={(event) => {
          // Tapping empty map clears the selection; marker taps also bubble here on iOS.
          if (event.nativeEvent.action !== "marker-press") selectAsset(null);
        }}
        onRegionChangeComplete={(_region, details) => {
          if (details?.isGesture) userMovedRef.current = true;
        }}
      >
        {visibleMarkers.map((marker) => (
          <Marker
            key={marker.id}
            coordinate={{ latitude: marker.lat, longitude: marker.lng }}
            title={marker.label}
            description={marker.subtitle}
            pinColor={assetDotStatusColor(marker.status)}
            onPress={() => selectAsset(marker.id)}
          />
        ))}
      </TraccarTileMap>

      {/* Map pictures are light, so the status bar needs dark icons here only. */}
      {focused ? <StatusBar barStyle="dark-content" /> : null}

      <View pointerEvents="box-none" style={[styles.top, { top }]}>
        <View style={[styles.statusBar, floatElevation]}>
          {STATUS_ORDER.map((status) => {
            const active = statusFilter === status;
            return (
              <Pressable
                key={status}
                style={[styles.statusItem, active && styles.statusItemActive]}
                onPress={() => setStatusFilter(active ? null : status)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${assetDotStatusLabel(status)}: ${statusCounts[status]}`}
              >
                <View style={styles.statusTop}>
                  <View style={[styles.dot, { backgroundColor: assetDotStatusColor(status) }]} />
                  <Text style={styles.statusCount}>{statusCounts[status]}</Text>
                </View>
                <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={styles.statusLabel}>{assetDotStatusLabel(status)}</Text>
              </Pressable>
            );
          })}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.layerBar} contentContainerStyle={styles.layerBarContent}>
          {MAP_LAYERS.map((layer) => {
            const active = layer.id === mapLayer;
            return (
              <Pressable
                key={layer.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [styles.layerChip, active && styles.layerChipActive, pressedStyle(pressed)]}
                onPress={() => setMapLayer(layer.id)}
              >
                <Text style={[styles.layerChipText, active && styles.layerChipTextActive]}>{layer.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {error ? <Notice kind="error" style={styles.notice}>{error}</Notice> : null}
        {degraded && !error ? <Notice kind="warning" style={styles.notice}>Some live tracker data may be delayed.</Notice> : null}
      </View>

      {loading && markers.length === 0 ? (
        <View pointerEvents="none" style={styles.loadingOverlay}>
          <View style={[styles.loadingCard, floatElevation]}>
            <ActivityIndicator color={colors.accent} />
            <Text style={styles.loadingText}>Loading live positions…</Text>
          </View>
        </View>
      ) : null}

      {/* Bottom stack: round controls on the right, then either the list or the selected vehicle. */}
      <View pointerEvents="box-none" style={[styles.bottom, showList && styles.bottomList]}>
        <View pointerEvents="box-none" style={styles.controls}>
          <Pressable
            style={[styles.roundButton, floatElevation]}
            onPress={() => void load(true)}
            disabled={refreshing}
            accessibilityRole="button"
            accessibilityLabel="Refresh live positions"
          >
            {refreshing ? <ActivityIndicator color={colors.accent} size="small" /> : <Icon name="refresh" size={24} color={colors.accent} />}
          </Pressable>
          <Pressable
            style={[styles.listToggle, floatElevation]}
            onPress={() => setShowList((value) => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showList }}
          >
            <Icon name={showList ? "chevron-down" : "format-list-bulleted"} size={20} color={colors.onDark} />
            <Text style={styles.listToggleText}>{showList ? "Hide list" : `List (${visibleMarkers.length})`}</Text>
          </Pressable>
        </View>

        {showList ? (
          <View style={[styles.listPanel, floatElevation]}>
            <FlatList
              data={visibleMarkers}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <Pressable
                  {...pressFeedback}
                  style={({ pressed }) => [styles.listRow, pressedStyle(pressed)]}
                  onPress={() => {
                    setShowList(false);
                    focusMarker(item);
                  }}
                >
                  <View style={[styles.dot, { backgroundColor: assetDotStatusColor(item.status) }]} />
                  <View style={styles.flex}>
                    <Text numberOfLines={1} style={styles.listTitle}>{item.label}</Text>
                    <Text numberOfLines={1} style={styles.listSub}>{item.subtitle}</Text>
                  </View>
                  <Icon name="crosshairs-gps" size={20} color={colors.textFaint} />
                </Pressable>
              )}
              ListEmptyComponent={
                loading ? undefined : <EmptyState icon="map-marker-off-outline" title="No vehicles to show" text="No assets with a live GPS position." />
              }
            />
          </View>
        ) : selected ? (
          <View style={[styles.detailCard, floatElevation]}>
            <View style={styles.detailHead}>
              <View style={[styles.dot, { backgroundColor: assetDotStatusColor(selected.status) }]} />
              <Text numberOfLines={1} style={styles.detailTitle}>{selected.label}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close vehicle details" hitSlop={12} onPress={() => selectAsset(null)}>
                <Icon name="close" size={22} />
              </Pressable>
            </View>
            <Text style={styles.detailSub}>{selected.subtitle}</Text>
            {selected.address ? (
              <View style={styles.detailLine}>
                <Icon name="map-marker-outline" size={16} />
                <Text style={styles.detailMeta}>{selected.address}</Text>
              </View>
            ) : null}
            {selected.fixTime ? (
              <View style={styles.detailLine}>
                <Icon name="clock-outline" size={16} />
                <Text style={styles.detailMeta}>Updated {fixTimeLabel(selected.fixTime)}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** "16 Dec, 21:05" in the phone's own time zone; unreadable values are shown as sent. */
function fixTimeLabel(raw: string): string {
  const at = new Date(raw);
  return Number.isNaN(at.getTime())
    ? raw
    : at.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.page },
  flex: { flex: 1, minWidth: 0 },
  map: { ...StyleSheet.absoluteFill },
  dot: { width: 10, height: 10, borderRadius: 5 },
  top: { position: "absolute", left: 0, right: 0 },
  statusBar: { flexDirection: "row", marginHorizontal: GUTTER, backgroundColor: colors.surface, borderRadius: radius.card, padding: 5 },
  statusItem: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: 14 },
  statusItemActive: { backgroundColor: colors.accentSoft },
  statusTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusCount: { color: colors.text, fontSize: 17, fontWeight: "800", fontVariant: ["tabular-nums"] },
  statusLabel: { color: colors.textMuted, fontSize: 12, fontWeight: "600", marginTop: 1 },
  layerBar: { flexGrow: 0, marginTop: 10 },
  layerBarContent: { gap: 8, paddingHorizontal: GUTTER, paddingBottom: 4 },
  layerChip: {
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 8
  },
  layerChipActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  layerChipText: { color: colors.text, fontWeight: "600", fontSize: 13 },
  layerChipTextActive: { color: colors.onDark },
  notice: { marginHorizontal: GUTTER, marginTop: 8, marginBottom: 0 },
  loadingOverlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  loadingCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.card,
    paddingHorizontal: 18,
    paddingVertical: 14
  },
  loadingText: { color: colors.text, fontWeight: "600" },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, gap: 12, paddingBottom: 14, maxHeight: "55%" },
  bottomList: { paddingBottom: 0 },
  controls: { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 10, paddingHorizontal: GUTTER },
  roundButton: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  listToggle: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.accent,
    borderRadius: 24,
    paddingHorizontal: 18
  },
  listToggleText: { color: colors.onDark, fontSize: 15, fontWeight: "700" },
  listPanel: {
    flexShrink: 1,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 8,
    overflow: "hidden"
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: GUTTER,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border
  },
  listTitle: { color: colors.text, fontSize: 15, fontWeight: "600" },
  listSub: { color: colors.textMuted, marginTop: 2, fontSize: 13 },
  detailCard: { marginHorizontal: GUTTER, backgroundColor: colors.surface, borderRadius: radius.card, padding: 16 },
  detailHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  detailTitle: { flex: 1, color: colors.text, fontWeight: "700", fontSize: 17 },
  detailSub: { color: colors.textMuted, marginTop: 6, fontSize: 14 },
  detailLine: { flexDirection: "row", gap: 6, marginTop: 8 },
  detailMeta: { flex: 1, color: colors.textMuted, fontSize: 13, lineHeight: 18 }
});
