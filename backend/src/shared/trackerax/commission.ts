import { TrackeraxError, trackeraxGet, trackeraxPost, type TrackeraxCallOptions } from "./client";
import { listTrackeraxDevices } from "./devices";
import type { TrackeraxConfig } from "./secrets";

/**
 * Puts a new Streamax device on TrackeraX, in the device group of its Vivi site. Vivi owns the hierarchy:
 * TrackeraX groups have no levels, so the title carries the path and the stored id is what links the two.
 */
export type SiteGroupStore = { get: () => Promise<string | null | undefined>; set: (groupId: string) => Promise<void> };

const text = (value: unknown) => String(value ?? "").trim();
const positive = (value: unknown) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? String(id) : "";
};

export const siteGroupTitle = (region: string, path: unknown[]) =>
  [text(region).toUpperCase(), ...path.map(text)].filter(Boolean).join(" / ");

async function listGroups(config: TrackeraxConfig, options?: TrackeraxCallOptions) {
  const groups: Array<{ id: string; title: string }> = [];
  for (let page = 1; page <= 20; page += 1) {
    const body = await trackeraxGet(config, "/devices_groups", { page, limit: 500 }, options);
    // Documented as an object with numbered rows next to "pagination".
    const rows = Array.isArray(body.data) ? body.data : Object.entries(body).filter(([key]) => /^\d+$/.test(key)).map(([, row]) => row);
    for (const row of rows as Record<string, unknown>[]) {
      if (positive(row?.id)) groups.push({ id: positive(row.id), title: text(row.title) });
    }
    const lastPage = Number((body.pagination as Record<string, unknown> | undefined)?.last_page ?? 1);
    if (!(page < lastPage)) break;
  }
  return groups;
}

async function ensureSiteGroup(config: TrackeraxConfig, title: string, store: SiteGroupStore, options?: TrackeraxCallOptions) {
  const [stored, groups] = [text(await store.get()), await listGroups(config, options)];
  // The id wins, so renaming a site (or a group) never splits its devices over two groups.
  if (stored && groups.some((group) => group.id === stored)) return stored;
  let id = groups.find((group) => group.title === title)?.id ?? "";
  if (!id) id = positive((await trackeraxPost(config, "/devices_groups/store", { title, open: true }, options)).id);
  if (!id) throw new TrackeraxError("The Streamax server did not create the site group.", 502);
  await store.set(id);
  return id;
}

export type StreamaxLink = { platformDeviceId: string; created: boolean };

export async function commissionStreamaxDevice(
  config: TrackeraxConfig,
  input: { asset: Record<string, unknown>; deviceType: string; groupTitle: string; groupStore: SiteGroupStore },
  options?: TrackeraxCallOptions
): Promise<StreamaxLink> {
  const imei = text(input.asset.imei);
  if (!imei) throw new TrackeraxError("This device needs its unique identifier first.", 400);

  // Already there (added by hand, or an earlier attempt that lost its answer): link it, change nothing.
  const found = await listTrackeraxDevices(config, { page: 1, limit: 500, search: imei }, options);
  const existing = found.devices.find((device) => device.platformImei.toLowerCase() === imei.toLowerCase());
  if (existing) return { platformDeviceId: existing.platformDeviceId, created: false };

  const groupId = await ensureSiteGroup(config, input.groupTitle, input.groupStore, options);
  const channels = Math.min(8, Math.max(1, Math.trunc(Number(input.asset.channelCount)) || 1));
  const created = await trackeraxPost(
    config,
    "/add_device",
    {
      name: text(input.asset.registration) || text(input.asset.assetDescription) || imei,
      imei,
      group_id: Number(groupId),
      plate_number: text(input.asset.registration),
      device_model: input.deviceType,
      has_camera: true,
      camera_channels: Array.from({ length: channels }, (_, index) => index + 1),
      // Required by the API; the values of its own documented example.
      icon_id: 1,
      fuel_measurement_id: 1,
      tail_length: 5,
      min_moving_speed: 6,
      min_fuel_fillings: 10,
      min_fuel_thefts: 10
    },
    options
  );
  const id = positive(created.id);
  if (!id) throw new TrackeraxError("The Streamax server did not confirm the new device.", 502);
  return { platformDeviceId: id, created: true };
}
