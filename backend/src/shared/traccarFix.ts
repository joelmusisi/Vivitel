const isoMs = (value: unknown) => {
  const parsed = Date.parse(String(value ?? "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Asset patch that puts a Traccar fix on the asset row, or null when the fix is not newer than
 * what the asset already shows. Position attributes never replace the asset's own `attributes`
 * (its compiled configuration), and empty values never blank out existing fields.
 */
export function buildTraccarFixAssetPatch(
  asset: Record<string, unknown>,
  fix: Record<string, unknown>,
  createdAt: string
): Record<string, unknown> | null {
  const assetId = String(asset.id ?? "").trim();
  const imei = String(asset.imei ?? fix.imei ?? "").trim();
  const fixMs = isoMs(createdAt);
  if (!assetId || !imei || !fixMs) return null;
  const shownMs = Math.max(isoMs(asset.lastSeen), isoMs(asset.lastPosition));
  if (shownMs && fixMs <= shownMs) return null;
  const { raw: _raw, attributes: _attributes, id: _id, deviceId: _deviceId, imei: _imei, ...fields } = fix;
  const patch: Record<string, unknown> = { id: assetId, imei };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && value !== "") patch[key] = value;
  }
  return patch;
}
