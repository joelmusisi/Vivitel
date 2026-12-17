import { apiFetch } from "./client";

export type FleetAsset = {
  id?: string;
  assetId?: string;
  deviceId?: string | number;
  traccarDeviceId?: string | number;
  registration?: string;
  assetDescription?: string;
  site?: string;
  imei?: string;
  status?: string;
  lat?: number;
  lng?: number;
};

export async function fetchAssets(): Promise<FleetAsset[]> {
  const body = await apiFetch<{ assets?: FleetAsset[] }>("/d1/assets", { method: "GET" });
  return Array.isArray(body?.assets) ? body.assets : [];
}

export type HierarchyDealer = {
  id: string;
  name: string;
  organisations?: Array<{
    id: string;
    name: string;
    databases?: Array<{
      id: string;
      name: string;
      sites?: Array<{ id: string; name: string }>;
    }>;
  }>;
};

export async function fetchHierarchy(): Promise<HierarchyDealer[]> {
  const body = await apiFetch<{ dealers?: HierarchyDealer[] }>("/b2/hierarchy", { method: "GET" });
  return Array.isArray(body?.dealers) ? body.dealers : [];
}
