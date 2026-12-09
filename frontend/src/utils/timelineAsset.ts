type AssetRow = Record<string, unknown>;

const text = (value: unknown) => String(value ?? "").trim();
const lower = (value: unknown) => text(value).toLowerCase();
const digits = (value: unknown) => text(value).replace(/\D+/g, "");

const registrationOf = (asset: AssetRow) => lower(asset.registration ?? asset.plate ?? asset.name);
const labelOf = (asset: AssetRow) =>
  `${text(asset.assetDescription ?? asset.description ?? asset.name)} ${text(asset.registration)}`.trim().toLowerCase();

/** One text is part of the other. An empty text is part of everything, so it never counts. */
const overlaps = (a: string, b: string) => Boolean(a && b) && (a.includes(b) || b.includes(a));

/** The asset behind the timeline's selection: by IMEI, then its exact registration, then the closest text. */
export function findTimelineAsset<T extends object>(
  assets: T[],
  wanted: { imei?: string; registration?: string; label?: string }
): T | undefined {
  const rows = assets.filter(Boolean) as Array<T & AssetRow>;
  const registration = lower(wanted.registration);
  const label = lower(wanted.label);
  return (
    (wanted.imei ? rows.find((asset) => digits(asset.imei ?? asset.uniqueId) === wanted.imei) : undefined) ??
    (registration ? rows.find((asset) => registrationOf(asset) === registration) : undefined) ??
    rows.find((asset) => overlaps(registrationOf(asset), registration)) ??
    rows.find((asset) => overlaps(labelOf(asset), label))
  );
}

/** Why the timeline is empty when no IMEI could be used, in words the user can act on. */
export function noTimelineTripsMessage(asset: object | null | undefined, name: string): string {
  if (!asset) return `${name} was not found in this site. Press Select to choose an asset.`;
  const row = asset as AssetRow;
  if (row.devicePlatform === "streamax") return text(row.platformDeviceId) ? "No trips found for this asset in this period." : "This camera is not linked yet. Save it again on the Assets page.";
  if (!text(row.imei ?? row.uniqueId)) return "This asset has no device IMEI. Add it on the Assets page.";
  if (!/^\d{14,17}$/.test(digits(row.imei ?? row.uniqueId))) return "The device IMEI of this asset is not valid. Correct it on the Assets page.";
  return "No trips found for this asset in this period.";
}
