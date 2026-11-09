import { useCallback, useEffect, useState } from "react";
import { getAssetsFromApi, getCamerasFromApi } from "./api";
import { resolveAssetDotStatus } from "./assetStatus";
import {
  cms808HierarchyActive,
  cms808OnlineLabel,
  isCms808StreamId,
  loadCms808Gps,
  loadCms808VehiclesForActiveHierarchy,
  primeCms808GpsBatch
} from "./cms808";
import { isCms808Server } from "./regionServers";
import { subscribeScopeChange } from "./tenantContext";

const REFRESH_MS = 60_000;
const GPS_REQUESTS_AT_ONCE = 5;

/** A saved asset or camera that has reported recently, whether moving or parked. */
export function streamRecordIsOnline(row: Record<string, unknown>): boolean {
  const camera = String(row.cameraStatus ?? "").trim().toLowerCase();
  if (camera === "online" || camera === "active" || camera === "connected") return true;
  const dot = resolveAssetDotStatus(row);
  return dot === "online" || dot === "warning";
}

async function readCameraOnlineStates(devices: string[]): Promise<Array<[string, boolean | null]>> {
  await primeCms808GpsBatch(devices).catch(() => undefined);
  const results: Array<[string, boolean | null]> = [];
  for (let index = 0; index < devices.length; index += GPS_REQUESTS_AT_ONCE) {
    const chunk = devices.slice(index, index + GPS_REQUESTS_AT_ONCE);
    results.push(
      ...(await Promise.all(
        chunk.map(async (device): Promise<[string, boolean | null]> => {
          try {
            return [device, cms808OnlineLabel(await loadCms808Gps(device)) === "online"];
          } catch {
            return [device, null];
          }
        })
      ))
    );
  }
  return results;
}

/**
 * Tells the Live Video Streaming rows which assets are online. CMSV6 cameras use only CMSV6
 * status; everything else uses its saved record. A failed check keeps the last known state.
 */
export function useLiveStreamOnline() {
  const [cmsOnline, setCmsOnline] = useState<Set<string>>(() => new Set());
  const [recordOnline, setRecordOnline] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const [assets, cameras, vehicles] = await Promise.all([
        getAssetsFromApi<Record<string, unknown>>().catch(() => []),
        getCamerasFromApi<Record<string, unknown>>().catch(() => []),
        cms808HierarchyActive() || isCms808Server() ? loadCms808VehiclesForActiveHierarchy().catch(() => []) : Promise.resolve([])
      ]);
      const devices = Array.from(new Set(vehicles.map((row) => String(row.devIdno ?? row.deviceId ?? "").trim()).filter(Boolean)));
      const states = await readCameraOnlineStates(devices);
      if (cancelled) return;

      const nextRecords = new Set<string>();
      for (const row of assets) {
        if (streamRecordIsOnline(row)) nextRecords.add(String(row.id ?? row.assetId ?? "").trim());
      }
      for (const row of cameras) {
        const status = String(row.status ?? row.cameraStatus ?? "").trim().toLowerCase();
        if (status === "online" || status === "active" || streamRecordIsOnline(row)) {
          nextRecords.add(String(row.cameraId ?? row.id ?? "").trim());
        }
      }
      setRecordOnline(nextRecords);
      setCmsOnline((current) => {
        const next = new Set(current);
        for (const [device, online] of states) {
          if (online === null) continue;
          if (online) next.add(`cms808:${device}`);
          else next.delete(`cms808:${device}`);
        }
        return next;
      });
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    const unsubscribe = subscribeScopeChange(() => void load());
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unsubscribe();
    };
  }, []);

  return useCallback(
    (row: { id: string; streamId: string }) =>
      isCms808StreamId(row.streamId) ? cmsOnline.has(row.streamId) : recordOnline.has(row.id),
    [cmsOnline, recordOnline]
  );
}
