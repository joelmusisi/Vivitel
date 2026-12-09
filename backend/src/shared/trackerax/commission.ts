import { applyStreamaxAlerts } from "./alerts";
import { TrackeraxError, trackeraxEditDevice, trackeraxGet, trackeraxPost, type TrackeraxCallOptions } from "./client";
import { listTrackeraxDevices } from "./devices";
import type { TrackeraxConfig } from "./secrets";

/**
 * Keeps a Streamax device on TrackeraX the same as its Vivi asset, in the device group of its Vivi site. Vivi owns the hierarchy:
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
    const body = await trackeraxGet(config, "/devices_groups", { page, limit: 100 }, options);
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

/** The site's group, or "" when it does not exist yet. */
async function findSiteGroup(config: TrackeraxConfig, title: string, store: SiteGroupStore, options?: TrackeraxCallOptions) {
  const [stored, groups] = [text(await store.get()), await listGroups(config, options)];
  // The id wins, so renaming a site (or a group) never splits its devices over two groups.
  if (stored && groups.some((group) => group.id === stored)) return stored;
  const id = groups.find((group) => group.title === title)?.id ?? "";
  if (id) await store.set(id);
  return id;
}

/** The platform refuses a group without devices, so the site's first device creates it. */
async function createSiteGroup(config: TrackeraxConfig, title: string, deviceId: string, store: SiteGroupStore, options?: TrackeraxCallOptions) {
  const id = positive((await trackeraxPost(config, "/devices_groups/store", { title, open: true, devices: [Number(deviceId)] }, options)).id);
  if (!id) throw new TrackeraxError("The Streamax server did not create the site group.", 502);
  await store.set(id);
  return id;
}

/** The device with this identifier. One identifier is one device, so a repeated save can never add a second. */
export async function findStreamaxDevice(config: TrackeraxConfig, imei: string, options?: TrackeraxCallOptions): Promise<string> {
  const found = await listTrackeraxDevices(config, { page: 1, limit: 500, search: imei }, options);
  return found.devices.find((device) => device.platformImei.toLowerCase() === imei.toLowerCase())?.platformDeviceId ?? "";
}

/** Documented as [1, 2]; also accepted as text ("[1,2]" or "1,2"), which is how the platform sends its other numbers. */
export const channelNumbers = (value: unknown): number[] =>
  (Array.isArray(value) ? value : typeof value === "string" ? value.split(/[^0-9]+/) : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 8);

/** Camera channels set on the device, so Vivi shows a button for each. 0 when the platform does not say. */
export async function readStreamaxChannels(config: TrackeraxConfig, deviceId: string, options?: TrackeraxCallOptions): Promise<number> {
  try {
    const body = await trackeraxGet(config, "/edit_device_data", { device_id: deviceId }, options);
    const item = body.item as Record<string, unknown> | undefined;
    const channels = channelNumbers(item?.camera_channels ?? body.camera_channels);
    return channels.length ? Math.max(...channels) : 0;
  } catch {
    return 0;
  }
}

export type StreamaxLink = { platformDeviceId: string; created: boolean };

export async function commissionStreamaxDevice(
  config: TrackeraxConfig,
  input: { asset: Record<string, unknown>; deviceType: string; groupTitle: string; groupStore: SiteGroupStore },
  options?: TrackeraxCallOptions
): Promise<StreamaxLink> {
  const imei = text(input.asset.imei);
  if (!imei) throw new TrackeraxError("This device needs its unique identifier first.", 400);

  // Already there (added by hand, or an earlier attempt that lost its answer): link it and bring it up to date.
  const existing = await findStreamaxDevice(config, imei, options);
  const groupId = await findSiteGroup(config, input.groupTitle, input.groupStore, options);
  const shared = {
    name: text(input.asset.registration) || text(input.asset.assetDescription) || imei,
    plate_number: text(input.asset.registration),
    device_model: input.deviceType
  };
  const update = async (deviceId: string): Promise<StreamaxLink> => {
    const group = groupId || (await createSiteGroup(config, input.groupTitle, deviceId, input.groupStore, options));
    await trackeraxEditDevice(config, deviceId, { ...shared, group_id: Number(group) }, options);
    return { platformDeviceId: deviceId, created: false };
  };
  if (existing) return update(existing);

  const channels = Math.min(8, Math.max(1, Math.trunc(Number(input.asset.channelCount)) || 1));
  const addition = trackeraxPost(
    config,
    "/add_device",
    {
      ...shared,
      ...(groupId ? { group_id: Number(groupId) } : {}),
      imei,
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
  let id = "";
  try {
    id = positive((await addition).id);
  } catch (error) {
    // Two saves at once, or a lost answer: the device may be there now.
    const added = await findStreamaxDevice(config, imei, options).catch(() => "");
    if (!added) throw error;
    return update(added);
  }
  if (!id) throw new TrackeraxError("The Streamax server did not confirm the new device.", 502);
  if (!groupId) await createSiteGroup(config, input.groupTitle, id, input.groupStore, options);
  return { platformDeviceId: id, created: true };
}

/** The asset is gone from Vivi: take the device out of its site group and switch off Vivi's alerts on it. */
export async function releaseStreamaxDevice(config: TrackeraxConfig, deviceId: string, options?: TrackeraxCallOptions) {
  await trackeraxEditDevice(config, deviceId, { group_id: 0 }, options);
  await applyStreamaxAlerts(config, deviceId, [], undefined, options);
}
