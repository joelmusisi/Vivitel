import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import MapView, { Marker, type Region } from "react-native-maps";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import TraccarTileMap from "../components/TraccarTileMap";
import {
  DEFAULT_MAP_LAYER,
  MAP_LAYERS,
  type MapLayerId
} from "../config/mapLayers";
import {
  fetchLiveMapMarkers,
  regionForMarkers,
  type LiveMapMarker
} from "../api/liveTracking";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { assetDotStatusColor, assetDotStatusLabel, type AssetDotStatus } from "../utils/assetStatus";
import { FLOATING_TAB_BAR_HEIGHT } from "../navigation/FloatingTabBar";
import { useAuth } from "../context/AuthContext";

const REFRESH_MS = 30_000;
/** Counters in the top status bar, in display order. */
const STATUS_ORDER: AssetDotStatus[] = ["online", "warning", "stale", "offline"];

export default function LiveTrackingScreen() {
  const { siteName, tenantId } = useAuth();
  const mapRef = useRef<MapView>(null);
  const insets = useSafeAreaInsets();
  // Overlays sit below the status bar / notch on both platforms instead of fixed offsets.
  const top = insets.top + 12;
  const [markers, setMarkers] = useState<LiveMapMarker[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [degraded, setDegraded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const [mapLayer, setMapLayer] = useState<MapLayerId>(DEFAULT_MAP_LAYER);
  // Tapping a counter in the top bar shows only the assets in that state.
  const [statusFilter, setStatusFilter] = useState<AssetDotStatus | null>(null);
  const insets = useSafeAreaInsets();
  const topInset = Math.max(insets.top, Platform.OS === "ios" ? 44 : 12);
  // The bottom navigation floats over the map: keep the map controls clear of it.
  const bottomClear = Math.max(insets.bottom, 10) + FLOATING_TAB_BAR_HEIGHT;

  const statusCounts = useMemo(() => {
    const counts: Record<AssetDotStatus, number> = { online: 0, warning: 0, stale: 0, offline: 0 };
    for (const marker of markers) counts[marker.status] += 1;
    return counts;
  }, [markers]);
  const visibleMarkers = useMemo(
    () => (statusFilter ? markers.filter((marker) => marker.status === statusFilter) : markers),
    [markers, statusFilter]
  );

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const result = await fetchLiveMapMarkers(siteName);
      setMarkers(result.markers);
      setDegraded(result.degraded);
      if (result.markers.length > 0) {
        const region = regionForMarkers(result.markers);
        mapRef.current?.animateToRegion(region, 450);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Could not load live positions.";
      setError(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [siteName]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, tenantId]);

  const selected = useMemo(
    () => markers.find((marker) => marker.id === selectedId) ?? null,
    [markers, selectedId]
  );

  const focusMarker = (marker: LiveMapMarker) => {
    setSelectedId(marker.id);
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

  const initialRegion = useMemo<Region>(() => regionForMarkers(markers), [markers]);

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
      >
        {visibleMarkers.map((marker) => (
          <Marker
            key={marker.id}
            coordinate={{ latitude: marker.lat, longitude: marker.lng }}
            title={marker.label}
            description={marker.subtitle}
            pinColor={assetDotStatusColor(marker.status)}
            onPress={() => setSelectedId(marker.id)}
          />
        ))}
      </TraccarTileMap>

      <View style={[styles.topRow, { top: topInset }]}>
        <View style={styles.statusBar}>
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
                <View style={[styles.statusCount, { backgroundColor: assetDotStatusColor(status) }]}>
                  <Text style={styles.statusCountText}>{statusCounts[status]}</Text>
                </View>
                <Text numberOfLines={1} style={styles.statusLabel}>{assetDotStatusLabel(status)}</Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          style={styles.refreshButton}
          onPress={() => void load(true)}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Refresh live positions"
        >
          {refreshing ? (
            <ActivityIndicator color="#1d6fd8" size="small" />
          ) : (
            <Text style={styles.refreshText}>↻</Text>
          )}
        </Pressable>
      </View>
      {degraded ? (
        <View style={[styles.degraded, { top: topInset + 118 }]}>
          <Text style={styles.degradedText}>Telemetry degraded</Text>
        </View>
      ) : null}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={[styles.layerBar, { top: topInset + 72 }]}
        contentContainerStyle={styles.layerBarContent}
      >
        {MAP_LAYERS.map((layer) => {
          const active = layer.id === mapLayer;
          return (
            <Pressable
              key={layer.id}
              {...pressFeedback}
              style={({ pressed }) => [styles.layerChip, active && styles.layerChipActive, pressedStyle(pressed)]}
              onPress={() => setMapLayer(layer.id)}
            >
              <Text style={[styles.layerChipText, active && styles.layerChipTextActive]}>{layer.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {loading && markers.length === 0 ? (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator color="#38bdf8" size="large" />
          <Text style={styles.loadingText}>Loading live positions…</Text>
        </View>
      ) : null}

      {error ? (
        <View style={[styles.banner, { top: topInset + 118 }]}>
          <Text style={styles.bannerText}>{error}</Text>
        </View>
      ) : null}

      {selected ? (
        <View style={[styles.detailCard, { bottom: bottomClear + 56 }]}>
          <Text style={styles.detailTitle}>{selected.label}</Text>
          <Text style={styles.detailSub}>{selected.subtitle}</Text>
          {selected.address ? <Text style={styles.detailMeta}>{selected.address}</Text> : null}
          {selected.fixTime ? <Text style={styles.detailMeta}>Updated {selected.fixTime}</Text> : null}
        </View>
      ) : null}

      <Pressable style={[styles.listToggle, { bottom: bottomClear + 6 }]} onPress={() => setShowList((value) => !value)}>
        <Text style={styles.listToggleText}>{showList ? "Hide list" : `List (${visibleMarkers.length})`}</Text>
      </Pressable>

      {showList ? (
        <View style={[styles.listPanel, { bottom: bottomClear }]}>
          <FlatList
            data={visibleMarkers}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                {...pressFeedback}
                style={({ pressed }) => [styles.listRow, pressedStyle(pressed)]}
                onPress={() => focusMarker(item)}
              >
                <View style={[styles.statusDot, { backgroundColor: assetDotStatusColor(item.status) }]} />
                <View style={styles.listTextWrap}>
                  <Text style={styles.listTitle}>{item.label}</Text>
                  <Text style={styles.listSub}>{item.subtitle}</Text>
                </View>
              </Pressable>
            )}
            ListEmptyComponent={
              !loading ? <Text style={styles.listEmpty}>No assets with a live GPS fix.</Text> : undefined
            }
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b1220" },
  map: { ...StyleSheet.absoluteFill },
  topRow: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  statusBar: {
    flex: 1,
    flexDirection: "row",
    backgroundColor: "rgba(232, 246, 252, 0.92)",
    borderRadius: 20,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.9)",
    shadowColor: "#0f172a",
    shadowOpacity: 0.15,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6
  },
  statusItem: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "transparent"
  },
  statusItemActive: { backgroundColor: "rgba(125, 211, 252, 0.35)", borderColor: "rgba(56, 189, 248, 0.55)" },
  statusCount: {
    minWidth: 26,
    height: 26,
    borderRadius: 13,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "rgba(255, 255, 255, 0.85)"
  },
  statusCountText: { color: "#0b1220", fontWeight: "800", fontSize: 12 },
  statusLabel: { color: "#111827", fontSize: 11, fontWeight: "600", marginTop: 3 },
  refreshButton: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(232, 246, 252, 0.95)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.9)",
    elevation: 6
  },
  refreshText: { color: "#1d6fd8", fontSize: 22, fontWeight: "800", lineHeight: 26 },
  degraded: {
    position: "absolute",
    alignSelf: "center",
    backgroundColor: "rgba(245, 158, 11, 0.95)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5
  },
  degradedText: { color: "#111827", fontSize: 12, fontWeight: "700" },
  layerBar: {
    position: "absolute",
    left: 16,
    right: 16,
    maxHeight: 44
  },
  layerBarContent: { gap: 8, paddingRight: 8 },
  layerChip: {
    backgroundColor: "rgba(232, 246, 252, 0.92)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.9)"
  },
  layerChipActive: {
    backgroundColor: "#1d6fd8",
    borderColor: "#1d6fd8"
  },
  layerChipText: { color: "#111827", fontWeight: "600", fontSize: 12 },
  layerChipTextActive: { color: "#ffffff" },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(11, 18, 32, 0.55)"
  },
  loadingText: { color: "#cbd5e1", marginTop: 12 },
  banner: {
    position: "absolute",
    left: 16,
    right: 16,
    backgroundColor: "rgba(127, 29, 29, 0.92)",
    borderRadius: 10,
    padding: 10
  },
  bannerText: { color: "#fecaca" },
  detailCard: {
    position: "absolute",
    left: 16,
    right: 16,
    backgroundColor: "rgba(17, 24, 39, 0.95)",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "#1f2937"
  },
  detailTitle: { color: "#f8fafc", fontWeight: "700", fontSize: 16 },
  detailSub: { color: "#cbd5e1", marginTop: 4 },
  detailMeta: { color: "#64748b", marginTop: 4, fontSize: 12 },
  listToggle: {
    position: "absolute",
    overflow: "hidden",
    right: 16,
    backgroundColor: "#111827",
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: "#334155"
  },
  listToggleText: { color: "#38bdf8", fontWeight: "700" },
  listPanel: {
    position: "absolute",
    left: 0,
    right: 0,
    maxHeight: "42%",
    backgroundColor: "#111827",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderWidth: 1,
    borderColor: "#1f2937",
    paddingTop: 8
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#1f2937"
  },
  statusDot: { width: 10, height: 10, borderRadius: 5, marginRight: 12 },
  listTextWrap: { flex: 1 },
  listTitle: { color: "#f8fafc", fontWeight: "600" },
  listSub: { color: "#94a3b8", marginTop: 2, fontSize: 12 },
  listEmpty: { color: "#94a3b8", textAlign: "center", padding: 20 }
});
