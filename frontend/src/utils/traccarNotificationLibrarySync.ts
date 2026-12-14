import type { NotificationRow } from "../data/notificationLibrary";
import {
  isActiveOnlyFuelNotificationDescription,
  traccarDefaultNotificationNames
} from "../data/notificationLibrary";
import {
  beginTraccarListCacheBatch,
  createTraccarComputedAttribute,
  createTraccarNotification,
  deleteTraccarComputedAttribute,
  deleteTraccarNotification,
  endTraccarListCacheBatch,
  getTraccarComputedAttributes,
  getTraccarNotifications,
  updateTraccarComputedAttribute,
  updateTraccarNotification,
  type TraccarComputedAttribute,
  type TraccarComputedAttributeWritePayload,
  type TraccarNotification,
  type TraccarNotificationWritePayload
} from "./api";
import { isGpsIotServer } from "./regionServers";
import { isDatabaseTenant, readActiveTenantId } from "./tenantContext";
import {
  buildComputedAttributeExpressionFromLibrary,
  buildJexlExpressionFromConditions,
  isFuelComputeNotification,
  readFuelComputeConfig,
  resolveComputedAttributeTypeFromLibrary,
  resolveFuelComputeOutputAttribute,
  type NotificationCondition,
  type ParameterCatalogRow
} from "./traccarAttributeMapper";
import {
  parseViviScopedLibraryId,
  readViviLibraryIdFromComputedItem,
  readViviMetaFromComputedItem,
  stripViviMarkerFromDescription
} from "./traccarComputedAttributeApi";
import type { DeviceBindingLike } from "./fuelComputeFromDevice";
import {
  buildFuelComputeExpressionFromDevice,
  buildFuelComputeOutputKey,
  buildMergedFuelComputeConfig,
  describeMissingFuelComputePrerequisites,
  fuelComputeReadyFromDevice
} from "./fuelComputeFromDevice";
import { buildTraccarNotificatorsForLibraryRow } from "./notificationAlertDelivery";
export type { NotificationCondition };

export type LibraryTraccarSyncOptions = {
  parameterCatalog?: ParameterCatalogRow[];
  tenantId?: string;
  deviceBinding?: DeviceBindingLike | null;
  /** Prefetched catalogs — avoids GET /notifications and GET /attributes/computed per item. */
  notificationsCatalog?: TraccarNotification[];
  computedAttributesCatalog?: TraccarComputedAttribute[];
  /** The event's name before this edit, so a rename updates its Traccar item instead of adding a second one. */
  previousDescription?: string;
};

export type TraccarScopedSyncContext = {
  tenantId: string;
  site: string;
  siteId?: string;
  configGroupId: string;
  configGroupName: string;
  bindingId: string;
  bindingName: string;
  traccarGroupId?: number;
};

const slug = (value: string) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function buildScopedViviLibraryId(scope: TraccarScopedSyncContext, eventKey: string) {
  return `vivi:${scope.tenantId}:${slug(scope.site)}:${slug(scope.configGroupId)}:${scope.bindingId}:${slug(eventKey)}`;
}

export function buildScopedComputedAttributeKey(scope: TraccarScopedSyncContext, eventKey: string) {
  const safe = slug(eventKey).replace(/-/g, "_");
  return `viviEvt_${slug(scope.site)}_${slug(scope.configGroupId)}_${safe}`.slice(0, 120);
}

export function readTraccarItemTenantId(item: { attributes?: Record<string, unknown>; description?: string } | null | undefined): string {
  const attrs = item?.attributes;
  if (attrs && typeof attrs === "object") {
    const direct = String((attrs as any).viviTenantId ?? "").trim();
    if (direct) return direct;
  }
  return readViviMetaFromComputedItem(item, "viviTenantId");
}

export function readTraccarItemSite(item: { attributes?: Record<string, unknown>; description?: string } | null | undefined): string {
  const attrs = item?.attributes;
  if (attrs && typeof attrs === "object") {
    const direct = String((attrs as any).viviSite ?? "").trim();
    if (direct) return direct;
  }
  return readViviMetaFromComputedItem(item, "viviSite");
}

export function readTraccarItemBindingId(item: { attributes?: Record<string, unknown>; description?: string } | null | undefined): string {
  const attrs = item?.attributes;
  if (attrs && typeof attrs === "object") {
    const direct = String((attrs as any).viviBindingId ?? "").trim();
    if (direct) return direct;
  }
  return readViviMetaFromComputedItem(item, "viviBindingId");
}

export function readTraccarItemConfigGroupId(item: { attributes?: Record<string, unknown>; description?: string } | null | undefined): string {
  const attrs = item?.attributes;
  if (attrs && typeof attrs === "object") {
    const direct = String((attrs as any).viviConfigGroupId ?? "").trim();
    if (direct) return direct;
  }
  return readViviMetaFromComputedItem(item, "viviConfigGroupId");
}

const TRACCAR_EVENT_TYPE_BY_NAME: Record<string, string> = {
  "status online": "deviceOnline",
  "status offline": "deviceOffline",
  "device inactive": "deviceUnknown",
  "device moving": "deviceMoving",
  "device stopped": "deviceStopped",
  "ignition on": "ignitionOn",
  "ignition off": "ignitionOff",
  "speed limit exceeded": "deviceOverspeed",
  "fuel drop": "deviceFuelDrop",
  "fuel raise": "deviceFuelIncrease",
  "fuel increase": "deviceFuelIncrease",
  "fuel siphoning": "deviceFuelDrop",
  "fuel gradual drop": "deviceFuelDrop",
  "fuel refill (detected)": "deviceFuelIncrease",
  "fuel siphoning (detected)": "deviceFuelDrop",
  "geofence entered": "geofenceEnter",
  "geofence exited": "geofenceExit",
  "alarm": "alarm",
  "media": "media",
  "driver changed": "driverChanged",
  "maintenance required": "maintenance"
};

export function toNotificationLibraryBindingId(row: NotificationRow): string {
  const eventId = String(row.eventId ?? "").trim();
  if (eventId) return `notification:${eventId}`;
  const slug = String(row.description ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `notification:${slug || "custom"}`;
}

export function toComputedAttributeKey(eventId: string): string {
  const safe = String(eventId ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return safe ? `viviEvt_${safe}` : "viviEvt_custom";
}

function normalizeKey(value: string): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function resolveTraccarNotificationType(description: string, libraryType: string): string {
  const mapped = TRACCAR_EVENT_TYPE_BY_NAME[normalizeKey(description)];
  if (mapped) return mapped;
  if (traccarDefaultNotificationNames.some((name) => normalizeKey(name) === normalizeKey(description))) {
    return "alarm";
  }
  if (normalizeKey(libraryType) === "default") return "alarm";
  return "alarm";
}

export { buildJexlExpressionFromConditions } from "./traccarAttributeMapper";

const eventNameKey = (value: unknown) =>
  normalizeKey(stripViviMarkerFromDescription(String(value ?? "")).replace(/^\*\s*/, ""));

/**
 * Whether a Traccar item is this library event. The name decides, never the event number: numbers are
 * per site and move when events are added or removed, so a match on the number alone updated (or deleted)
 * another event's item and left a second copy of this one behind.
 */
export function traccarItemMatchesLibraryRow(
  item: { attributes?: Record<string, unknown>; description?: string } | null | undefined,
  row: NotificationRow,
  tenantId?: string,
  previousDescription?: string
): boolean {
  if (!item) return false;
  if (tenantId) {
    const itemTenant = readTraccarItemTenantId(item);
    if (itemTenant && itemTenant !== tenantId) return false;
  }
  // Items of a configuration group or of a location have their own owner.
  if (parseViviScopedLibraryId(readViviLibraryIdFromComputedItem(item))) return false;
  const attrs = (item.attributes ?? {}) as Record<string, unknown>;
  if (attrs.viviLocationAlertId || attrs.viviLocationOverspeedMarker) return false;
  const name = eventNameKey(item.description);
  return Boolean(name) && [row.description, previousDescription].some((own) => eventNameKey(own) === name);
}

export function buildTraccarNotificationPayloadFromLibrary(
  row: NotificationRow,
  bindingId = toNotificationLibraryBindingId(row),
  _scope?: TraccarScopedSyncContext,
  options?: LibraryTraccarSyncOptions
): TraccarNotificationWritePayload {
  const description = String(row.description ?? "").trim();
  const eventId = String(row.eventId ?? "").trim();
  const availability = String(row.availability ?? "").trim();
  const libraryType = String(row.type ?? "").trim();
  const parameters = row.parameters ?? {};
  const conditions = Array.isArray((parameters as any).conditions) ? (parameters as any).conditions : [];
  const libraryId = bindingId;
  const tenantId = options?.tenantId ?? "";

  return {
    type: resolveTraccarNotificationType(description, libraryType),
    description,
    // Available publishes the notification. It must still be linked per device,
    // otherwise one site's threshold fires for every asset on the server.
    always: false,
    commandId: 0,
    calendarId: 0,
    notificators: buildTraccarNotificatorsForLibraryRow(row),
    attributes: {
      viviLibraryId: libraryId,
      viviSource: "notification-library",
      viviBindingId: bindingId,
      ...(tenantId ? { viviTenantId: tenantId } : {}),
      ...(eventId ? { viviEventId: eventId } : {}),
      ...(libraryType ? { viviType: libraryType } : {}),
      ...(availability ? { viviAvailability: availability } : {}),
      viviConfig: JSON.stringify({
        description,
        eventId,
        type: libraryType,
        availability,
        notificationVideo: row.notificationVideo ?? null,
        parameters
      }),
      viviConditions: JSON.stringify(conditions),
      viviComputedExpression: buildJexlExpressionFromConditions(conditions, options?.parameterCatalog)
    }
  };
}

export function buildTraccarComputedAttributePayloadFromLibrary(
  row: NotificationRow,
  _scope?: TraccarScopedSyncContext,
  options?: LibraryTraccarSyncOptions
): TraccarComputedAttributeWritePayload {
  const description = String(row.description ?? "").trim();
  const eventId = String(row.eventId ?? "").trim();
  const bindingId = toNotificationLibraryBindingId(row);
  const fuelCompute = buildMergedFuelComputeConfig(row, options?.deviceBinding ?? null);
  const isFuelCompute = fuelCompute != null;
  const expression =
    buildFuelComputeExpressionFromDevice(row, options?.deviceBinding ?? null, options?.parameterCatalog) ??
    buildComputedAttributeExpressionFromLibrary(
      row,
      options?.parameterCatalog,
      options?.deviceBinding ?? null
    );
  const computedType = resolveComputedAttributeTypeFromLibrary(row, options?.parameterCatalog);
  const tenantId = options?.tenantId ?? "";
  const attribute = isFuelCompute
    ? buildFuelComputeOutputKey(row)
    : toComputedAttributeKey(eventId || bindingId);

  return {
    description: description || bindingId,
    attribute,
    expression,
    type: computedType,
    priority: isFuelCompute ? 1 : 0,
    attributes: {
      viviLibraryId: bindingId,
      viviSource: "notification-library",
      viviBindingId: bindingId,
      ...(tenantId ? { viviTenantId: tenantId } : {}),
      ...(eventId ? { viviEventId: eventId } : {}),
      ...(isFuelCompute ? { viviComputeKind: "fuel-level" } : {}),
      viviConfig: JSON.stringify({
        description,
        eventId,
        type: row.type,
        availability: row.availability,
        notificationVideo: row.notificationVideo ?? null,
        parameters: row.parameters ?? null
      }),
      viviComputedExpression: expression
    }
  };
}

function readViviLibraryId(item: { attributes?: Record<string, unknown>; description?: string } | null | undefined): string {
  const attrs = item?.attributes;
  if (attrs && typeof attrs === "object") {
    const fromAttrs = String((attrs as any).viviLibraryId ?? "").trim();
    if (fromAttrs) return fromAttrs;
  }
  return readViviLibraryIdFromComputedItem(item);
}

function readComputedAttributeKey(item: TraccarComputedAttribute | null | undefined): string {
  return String(item?.attribute ?? "").trim();
}

function isAvailable(row: NotificationRow): boolean {
  return normalizeKey(String(row.availability ?? "")) === "available";
}

function positiveId(value: unknown): number | null {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isUselessComputedExpression(expression: string): boolean {
  const expr = String(expression ?? "").trim().toLowerCase();
  return !expr || expr === "null";
}

/** Whether this library row should create/update a Traccar computed attribute. */
export function libraryRowNeedsComputedAttribute(
  row: NotificationRow,
  options?: LibraryTraccarSyncOptions
): boolean {
  if (isActiveOnlyFuelNotificationDescription(row.description)) return false;
  if (isFuelComputeNotification(row)) return true;
  const payload = buildTraccarComputedAttributePayloadFromLibrary(row, undefined, options);
  return !isUselessComputedExpression(payload.expression);
}

async function loadNotificationsCatalog(options?: LibraryTraccarSyncOptions): Promise<TraccarNotification[]> {
  if (Array.isArray(options?.notificationsCatalog)) return options!.notificationsCatalog!;
  return getTraccarNotifications({ strict: true });
}

async function loadComputedAttributesCatalog(
  options?: LibraryTraccarSyncOptions
): Promise<TraccarComputedAttribute[]> {
  if (Array.isArray(options?.computedAttributesCatalog)) return options!.computedAttributesCatalog!;
  return getTraccarComputedAttributes({ strict: true });
}

type CatalogItem = { id?: number | string; attributes?: Record<string, unknown>; description?: string };

/** The item of this event: the one saved with it when it still is this event, else the one with its name. */
function findLibraryItemInCatalog<T extends CatalogItem>(
  items: T[],
  row: NotificationRow,
  storedId: number | null,
  options?: LibraryTraccarSyncOptions
): T | null {
  const tenantId = String(options?.tenantId ?? "").trim() || undefined;
  const own = items.filter((item) => traccarItemMatchesLibraryRow(item, row, tenantId, options?.previousDescription));
  return (
    own.find((item) => storedId && positiveId(item.id) === storedId) ??
    own.find((item) => tenantId && readTraccarItemTenantId(item) === tenantId) ??
    own[0] ??
    null
  );
}

/** A saved id counts only while the server's list shows it as this event. Without a list it is still tried. */
const trustedStoredId = (items: CatalogItem[], storedId: number | null, found: CatalogItem | null) =>
  storedId && (positiveId(found?.id) === storedId || !items.length) ? storedId : null;

async function findLibraryNotification(row: NotificationRow, options?: LibraryTraccarSyncOptions) {
  const items = await loadNotificationsCatalog(options);
  const storedId = positiveId(row.traccarNotificationId);
  const existing = findLibraryItemInCatalog(items, row, storedId, options);
  return { storedId: trustedStoredId(items, storedId, existing), existingId: positiveId(existing?.id) };
}

async function findLibraryComputedAttribute(
  row: NotificationRow,
  attributeKey: string,
  options?: LibraryTraccarSyncOptions
) {
  const items = await loadComputedAttributesCatalog(options);
  const storedId = positiveId(row.traccarComputedAttributeId);
  const existing =
    findLibraryItemInCatalog(items, row, storedId, options) ??
    // Fuel level is written under a name of its own ("fuelLevel"), not under an event number.
    (isFuelComputeNotification(row)
      ? items.find(
          (item) =>
            readComputedAttributeKey(item) === attributeKey
            && Boolean(options?.tenantId)
            && readTraccarItemTenantId(item) === options!.tenantId
            && !parseViviScopedLibraryId(readViviLibraryId(item))
        ) ?? null
      : null);
  return { storedId: trustedStoredId(items, storedId, existing), existingId: positiveId(existing?.id) };
}

export type LibraryTraccarSyncResult = {
  ok: boolean;
  notificationOk: boolean;
  computedOk: boolean;
  error?: string;
  /** True when a computed attribute was intentionally not written. */
  computedSkipped?: boolean;
  traccarNotificationId?: number | null;
  traccarComputedAttributeId?: number | null;
};

async function removeDuplicateTraccarNotifications(
  row: NotificationRow,
  keepId: number,
  options?: LibraryTraccarSyncOptions
): Promise<void> {
  const tenantId = String(options?.tenantId ?? "").trim();
  const items = await loadNotificationsCatalog(options);
  const extras = items.filter((item) => {
    const id = positiveId(item.id);
    if (!id || id === keepId) return false;
    // Only a library item is a copy; a notification somebody made in Traccar by hand is left alone,
    // and so is one without a tenant: the server is shared, so it may be another customer's.
    return isLibraryTraccarItem(item)
      && (!tenantId || readTraccarItemTenantId(item) === tenantId)
      && traccarItemMatchesLibraryRow(item, row, tenantId || undefined, options?.previousDescription);
  });
  for (const item of extras) {
    const id = positiveId(item.id);
    if (!id) continue;
    await deleteTraccarNotification(id).catch(() => undefined);
  }
  if (extras.length && Array.isArray(options?.notificationsCatalog)) {
    // Drop deleted ids from the in-batch catalog so later syncs do not re-pick them.
    const deleted = new Set(extras.map((item) => positiveId(item.id)).filter((id): id is number => Boolean(id)));
    options!.notificationsCatalog = options!.notificationsCatalog.filter((item) => {
      const id = positiveId(item.id);
      return !id || !deleted.has(id);
    });
  }
}

async function removeDuplicateTraccarComputedAttributes(
  row: NotificationRow,
  keepId: number,
  tenantId: string,
  options?: LibraryTraccarSyncOptions
): Promise<void> {
  const items = await loadComputedAttributesCatalog(options);
  const extras = items.filter((item) => {
    const id = positiveId(item.id);
    if (!id || id === keepId) return false;
    return isLibraryTraccarItem(item)
      && (!tenantId || readTraccarItemTenantId(item) === tenantId)
      && traccarItemMatchesLibraryRow(item, row, tenantId || undefined, options?.previousDescription);
  });
  for (const item of extras) {
    const id = positiveId(item.id);
    if (!id) continue;
    await deleteTraccarComputedAttribute(id).catch(() => undefined);
  }
  if (extras.length && Array.isArray(options?.computedAttributesCatalog)) {
    const deleted = new Set(extras.map((item) => positiveId(item.id)).filter((id): id is number => Boolean(id)));
    options!.computedAttributesCatalog = options!.computedAttributesCatalog.filter((item) => {
      const id = positiveId(item.id);
      return !id || !deleted.has(id);
    });
  }
}

async function upsertTraccarNotification(
  row: NotificationRow,
  payload: TraccarNotificationWritePayload,
  options?: LibraryTraccarSyncOptions
): Promise<{ ok: boolean; id: number | null; error?: string }> {
  const { storedId, existingId } = await findLibraryNotification(row, options);
  if (storedId) {
    const result = await updateTraccarNotification(storedId, payload);
    if (result.ok) {
      const id = positiveId(result.body?.id) ?? storedId;
      await removeDuplicateTraccarNotifications(row, id, options);
      return { ok: true, id };
    }
    if (result.status !== 404) {
      return { ok: false, id: storedId, error: result.error };
    }
  }

  if (existingId && existingId !== storedId) {
    const result = await updateTraccarNotification(existingId, payload);
    if (result.ok) {
      const id = positiveId(result.body?.id) ?? existingId;
      await removeDuplicateTraccarNotifications(row, id, options);
      return { ok: true, id };
    }
    return {
      ok: false,
      id: existingId,
      error: result.error
    };
  }

  const created = await createTraccarNotification(payload);
  if (created.ok) {
    const id = positiveId(created.body?.id);
    if (id) await removeDuplicateTraccarNotifications(row, id, options);
    return { ok: true, id };
  }
  return {
    ok: false,
    id: null,
    error: created.error
  };
}

async function upsertTraccarComputedAttribute(
  row: NotificationRow,
  payload: TraccarComputedAttributeWritePayload,
  tenantId: string,
  options?: LibraryTraccarSyncOptions
): Promise<{ ok: boolean; id: number | null; error?: string }> {
  const { storedId, existingId } = await findLibraryComputedAttribute(row, payload.attribute, options);
  if (storedId) {
    const result = await updateTraccarComputedAttribute(storedId, { ...payload, id: storedId });
    if (result.ok) {
      const id = positiveId(result.body?.id) ?? storedId;
      await removeDuplicateTraccarComputedAttributes(row, id, tenantId, options);
      return { ok: true, id };
    }
    if (result.status !== 404) {
      return { ok: false, id: storedId, error: result.error };
    }
  }

  if (existingId && existingId !== storedId) {
    const result = await updateTraccarComputedAttribute(existingId, { ...payload, id: existingId });
    if (result.ok) {
      const id = positiveId(result.body?.id) ?? existingId;
      await removeDuplicateTraccarComputedAttributes(row, id, tenantId, options);
      return { ok: true, id };
    }
    return {
      ok: false,
      id: existingId,
      error: result.error
    };
  }

  const created = await createTraccarComputedAttribute(payload);
  if (created.ok) {
    const id = positiveId(created.body?.id);
    if (id) await removeDuplicateTraccarComputedAttributes(row, id, tenantId, options);
    return { ok: true, id };
  }
  return {
    ok: false,
    id: null,
    error: created.error
  };
}

export async function syncNotificationLibraryItemToTraccar(
  row: NotificationRow,
  options?: LibraryTraccarSyncOptions
): Promise<LibraryTraccarSyncResult> {
  const tenantId = options?.tenantId ?? readActiveTenantId();
  if (!tenantId || !isDatabaseTenant(tenantId)) {
    return { ok: false, notificationOk: false, computedOk: false, error: "Select a database before syncing to VIVI." };
  }

  // UK GPS IoT: notifications stay in site library + bindings; GetEvents / GetTelemetry
  // supply event ids and history. Never create Traccar notification duplicates.
  if (isGpsIotServer()) {
    return {
      ok: true,
      notificationOk: true,
      computedOk: true,
      computedSkipped: true,
      traccarNotificationId: positiveId(row.traccarNotificationId),
      traccarComputedAttributeId: positiveId(row.traccarComputedAttributeId)
    };
  }

  const syncOptions: LibraryTraccarSyncOptions = { ...options, tenantId };
  const libraryId = toNotificationLibraryBindingId(row);
  const available = isAvailable(row);

  if (!available) {
    const removed = await deleteNotificationLibraryItemFromTraccar(row, syncOptions);
    return {
      ...removed,
      traccarNotificationId: null,
      traccarComputedAttributeId: null
    };
  }

  const notificationPayload = buildTraccarNotificationPayloadFromLibrary(row, libraryId, undefined, syncOptions);
  const computedPayload = buildTraccarComputedAttributePayloadFromLibrary(row, undefined, syncOptions);
  const activeOnlyFuel = isActiveOnlyFuelNotificationDescription(row.description);
  const fuelComputeOnly = isFuelComputeNotification(row);
  const fuelNeedsDevice = fuelComputeOnly && !fuelComputeReadyFromDevice(row, syncOptions.deviceBinding ?? null);
  const needsComputed = libraryRowNeedsComputedAttribute(row, syncOptions);

  let notificationOk = false;
  let computedOk = false;
  let computedSkipped = false;
  let error = "";
  let traccarNotificationId: number | null = positiveId(row.traccarNotificationId);
  let traccarComputedAttributeId: number | null = positiveId(row.traccarComputedAttributeId);

  if (!fuelComputeOnly) {
    try {
      const result = await upsertTraccarNotification(row, notificationPayload, syncOptions);
      notificationOk = result.ok;
      if (result.ok) traccarNotificationId = result.id;
      if (!result.ok) error = result.error || error;
    } catch (err: any) {
      error = String(err?.message ?? err);
    }
  } else {
    notificationOk = true;
    traccarNotificationId = null;
    try {
      const { storedId, existingId } = await findLibraryNotification(row, syncOptions);
      const id = storedId ?? existingId;
      if (id) await deleteTraccarNotification(id);
    } catch {
      // Fuel compute entries only publish a computed attribute.
    }
  }

  if (activeOnlyFuel) {
    computedOk = true;
    computedSkipped = true;
    traccarComputedAttributeId = null;
    try {
      const { storedId, existingId } = await findLibraryComputedAttribute(row, computedPayload.attribute, syncOptions);
      const id = storedId ?? existingId;
      if (id) await deleteTraccarComputedAttribute(id);
    } catch {
      // Native fuel events do not use computed attributes.
    }
  } else if (fuelNeedsDevice) {
    computedOk = false;
    error =
      describeMissingFuelComputePrerequisites(row, syncOptions.deviceBinding ?? null) ||
      "Connect Fuel on the device binding with IO input, Max capacity (L), and Max mV, then compile the configuration group.";
  } else if (!needsComputed) {
    computedOk = true;
    computedSkipped = true;
    traccarComputedAttributeId = null;
    // Only clean stale attrs when we already know an id or have a prefetched catalog (no extra GET).
    try {
      if (positiveId(row.traccarComputedAttributeId) || Array.isArray(syncOptions.computedAttributesCatalog)) {
        const { storedId, existingId } = await findLibraryComputedAttribute(row, computedPayload.attribute, syncOptions);
        const id = storedId ?? existingId;
        if (id) await deleteTraccarComputedAttribute(id);
      }
    } catch {
      // Best-effort cleanup only.
    }
  } else {
    try {
      const result = await upsertTraccarComputedAttribute(row, computedPayload, tenantId, syncOptions);
      computedOk = result.ok;
      if (result.ok) traccarComputedAttributeId = result.id;
      if (!result.ok) error = result.error || error;
    } catch (err: any) {
      computedOk = false;
      error = error || String(err?.message ?? err);
    }
  }

  const ok = activeOnlyFuel
    ? notificationOk
    : fuelNeedsDevice
      ? false
      : notificationOk && computedOk;

  return {
    ok,
    notificationOk,
    computedOk,
    ...(computedSkipped ? { computedSkipped: true } : {}),
    traccarNotificationId,
    traccarComputedAttributeId,
    ...(error ? { error } : {})
  };
}

export async function deleteNotificationLibraryItemFromTraccar(
  row: NotificationRow,
  options?: LibraryTraccarSyncOptions
): Promise<LibraryTraccarSyncResult> {
  const libraryId = toNotificationLibraryBindingId(row);
  const scopedOptions = { ...options, tenantId: options?.tenantId ?? readActiveTenantId() };
  const attributeKey = isFuelComputeNotification(row)
    ? buildFuelComputeOutputKey(row)
    : toComputedAttributeKey(String(row.eventId ?? "").trim() || libraryId);
  let notificationOk = true;
  let computedOk = true;
  let error = "";

  try {
    const { storedId, existingId } = await findLibraryNotification(row, scopedOptions);
    const id = storedId ?? existingId;
    if (id) {
      const result = await deleteTraccarNotification(id);
      notificationOk = result.ok || result.status === 404;
      if (!notificationOk) error = result.error || error;
    }
  } catch (err: any) {
    notificationOk = false;
    error = String(err?.message ?? err);
  }

  try {
    const { storedId, existingId } = await findLibraryComputedAttribute(row, attributeKey, scopedOptions);
    const id = storedId ?? existingId;
    if (id) {
      const result = await deleteTraccarComputedAttribute(id);
      computedOk = result.ok || result.status === 404;
      if (!computedOk) error = result.error || error;
    }
  } catch (err: any) {
    computedOk = false;
    error = error || String(err?.message ?? err);
  }

  return {
    ok: notificationOk && computedOk,
    notificationOk,
    computedOk,
    traccarNotificationId: null,
    traccarComputedAttributeId: null,
    ...(error ? { error } : {})
  };
}

export type UnavailableLibraryCleanupPlan = {
  notifications: TraccarNotification[];
  computedAttributes: TraccarComputedAttribute[];
  /** Library items on VIVI with no tenant tag: they may belong to another tenant, so they stay. */
  untaggedSkipped: number;
};

/** A notification-library item (not a config-group binding item, which carries a scoped id). */
function isLibraryTraccarItem(item: { attributes?: Record<string, unknown>; description?: string }): boolean {
  const id = readViviLibraryId(item);
  if (parseViviScopedLibraryId(id)) return false;
  const source = String((item.attributes as any)?.viviSource ?? "").trim();
  return id.startsWith("notification:") || source === "notification-library";
}

/**
 * VIVI (Traccar) notifications and computed attributes to remove because their library entry is
 * Unavailable. Traccar is shared by every tenant and its library items are per tenant, not per
 * site, so an item goes only when it is tagged with this tenant and the entry is Available in
 * none of the tenant's site libraries.
 */
export function planUnavailableLibraryCleanup(input: {
  tenantId: string;
  siteLibraries: NotificationRow[][];
  notifications: TraccarNotification[];
  computedAttributes: TraccarComputedAttribute[];
}): UnavailableLibraryCleanupPlan {
  const tenantId = String(input.tenantId ?? "").trim();
  const rows = input.siteLibraries.flat();
  const available = rows.filter((row) => isAvailable(row));
  const availableIds = new Set(available.map((row) => toNotificationLibraryBindingId(row)));
  const unavailable = rows.filter(
    (row) => !isAvailable(row) && !availableIds.has(toNotificationLibraryBindingId(row))
  );
  let untaggedSkipped = 0;

  const pick = <T extends { attributes?: Record<string, unknown>; description?: string }>(items: T[]): T[] =>
    items.filter((item) => {
      if (!tenantId || !isLibraryTraccarItem(item)) return false;
      if (!unavailable.some((row) => traccarItemMatchesLibraryRow(item, row, tenantId))) return false;
      if (available.some((row) => traccarItemMatchesLibraryRow(item, row, tenantId))) return false;
      const itemTenant = readTraccarItemTenantId(item);
      if (itemTenant !== tenantId) {
        if (!itemTenant) untaggedSkipped += 1;
        return false;
      }
      return true;
    });

  return {
    notifications: pick(input.notifications),
    computedAttributes: pick(input.computedAttributes),
    untaggedSkipped
  };
}

/** Prefetch both catalogs once for a multi-item sync batch. */
export async function prefetchTraccarLibraryCatalogs(): Promise<{
  notifications: TraccarNotification[];
  computedAttributes: TraccarComputedAttribute[];
}> {
  const [notifications, computedAttributes] = await Promise.all([
    getTraccarNotifications({ strict: true }),
    getTraccarComputedAttributes({ strict: true })
  ]);
  return { notifications, computedAttributes };
}

export async function syncNotificationLibraryItemsToTraccar(rows: NotificationRow[]): Promise<{
  ok: boolean;
  synced: number;
  failed: number;
  errors: string[];
  results: LibraryTraccarSyncResult[];
}> {
  beginTraccarListCacheBatch();
  try {
    const catalogs = await prefetchTraccarLibraryCatalogs();
    let synced = 0;
    let failed = 0;
    const errors: string[] = [];
    const results: LibraryTraccarSyncResult[] = [];

    for (const row of rows) {
      const result = await syncNotificationLibraryItemToTraccar(row, {
        notificationsCatalog: catalogs.notifications,
        computedAttributesCatalog: catalogs.computedAttributes
      });
      results.push(result);
      if (result.ok) synced += 1;
      else {
        failed += 1;
        if (result.error) errors.push(`${row.description}: ${result.error}`);
      }
    }

    return { ok: failed === 0, synced, failed, errors, results };
  } finally {
    endTraccarListCacheBatch();
  }
}

export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await fn(items[index], index);
      }
    })
  );
  return results;
}
