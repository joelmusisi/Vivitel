import {
  AlertEmailRetryableError,
  alertEmailEventKey,
  createRecipientEmailResolver,
  isAlertTooOldToEmail,
  sendAlertEmailOnce
} from "./alertEmailDelivery";
import { buildAlertMapAttachment } from "./alertMapImage";
import {
  CONTINUOUS_FALLBACK_SECONDS,
  allowedDeviceActions,
  createTraccarSender,
  digitalOutputCommand,
  libraryRowDeviceActions,
  loadAssetDeviceBinding,
  sendDeviceCommand
} from "./alertDeviceActions";
import { buildAlertSmsText, sendAlertSmsOnce } from "./alertSms";
import {
  buildAlertMapImageUrl,
  buildDeviceAlertEmailHtml,
  buildDeviceAlertEmailSubject,
  buildDeviceAlertEmailText,
  reverseGeocodeLabel,
  resolveAssetOrganisation,
  resolveAssetRegistration,
  formatCompassHeading,
  formatNotificationDateTime,
  loadSiteTimeZoneSettings,
  resolveNotificationValue,
  resolveSystemAssetId,
  type DeviceAlertEmailEvent,
  type SiteTimeZoneSettings
} from "./deviceAlertEmail";
import {
  isServerEvaluatedLibraryRow,
  nativeTraccarTypeForLibraryRow,
  type ServerLibraryRow
} from "./serverAlertRules";
import { alertSelectionAllows, bindingCoversSiteEvent, libraryNotificationIsAvailable } from "./siteNotificationScope";
import { resolveUserAlertDeliveryFromParameters } from "./notificationAlertDelivery";
import { eventSpeedKph, eventSpeedLimitKph, locationRulesForEvent, speedLimitText } from "./locationAlertRules";
import { pairedCamera, recordsVideo } from "./trackerax/pairedCamera";
import {
  alertDedupeKey,
  appendInAppAlert,
  loadSiteNotificationLibrary,
  loadViviNotificationRules,
  type UserAlertDispatchEnv,
  type ViviNotificationRule
} from "./userAlertDispatch";

type AlertRecipientRef = {
  id?: string;
  name?: string;
  email?: string;
  mobile?: string;
};

type DeviceAlertBinding = {
  id?: string;
  name?: string;
  site?: string;
  monitoredEvents?: string[];
  sendFor?: string;
  selectedAssets?: string[];
  selectedDrivers?: string[];
  emailRecipients?: AlertRecipientRef[];
  pushRecipients?: AlertRecipientRef[];
  recipients?: Array<{ name?: string; channel?: string }>;
  notificationOwner?: string;
  message?: string;
  messageTokens?: string[];
};

const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase();

function isDeviceAlertBinding(binding: DeviceAlertBinding): boolean {
  return Boolean(
    String(binding.sendFor ?? "").trim()
    || String(binding.notificationOwner ?? "").trim()
    || String(binding.message ?? "").trim()
    || (Array.isArray(binding.emailRecipients) && binding.emailRecipients.length > 0)
    || (Array.isArray(binding.pushRecipients) && binding.pushRecipients.length > 0)
    || (Array.isArray(binding.recipients) && binding.recipients.length > 0)
    || (Array.isArray(binding.selectedAssets) && binding.selectedAssets.length > 0)
    || (Array.isArray(binding.selectedDrivers) && binding.selectedDrivers.length > 0)
  );
}

function readBindingEmailRecipients(binding: DeviceAlertBinding): AlertRecipientRef[] {
  if (Array.isArray(binding.emailRecipients) && binding.emailRecipients.length) {
    // Users without a saved address still count: their current email is looked up by id.
    return binding.emailRecipients.filter((row) => {
      const id = String(row?.id ?? "").trim();
      return String(row?.email ?? "").includes("@") || (Boolean(id) && !id.startsWith("contact-"));
    });
  }
  return (binding.recipients ?? [])
    .filter((row) => normalize(row?.channel) === "email" || !row?.channel)
    .map((row) => ({ name: row?.name, email: row?.name }))
    .filter((row) => String(row.email ?? "").includes("@"));
}

/** Whether any vehicle of the customer has a camera beside its tracker. */
async function hasPairedCameras(env: UserAlertDispatchEnv, tenantId: string): Promise<boolean> {
  const found = await env.VIVI_D1.prepare(`SELECT id FROM assets WHERE tenant_id = ?1 AND data LIKE '%"videoDeviceId":"%' LIMIT 1`).bind(tenantId).all();
  return Boolean(found.results?.length);
}

/** Every notification binding of the customer. */
async function loadNotificationBindings(env: UserAlertDispatchEnv, tenantId: string): Promise<DeviceAlertBinding[]> {
  const result = await env.VIVI_D1.prepare(
    "SELECT data FROM bindings WHERE tenant_id = ?1 AND type = ?2 ORDER BY updated_at DESC"
  )
    .bind(tenantId, "notifications")
    .all<{ data?: string }>();

  const bindings: DeviceAlertBinding[] = [];
  for (const row of result.results ?? []) {
    try {
      bindings.push(JSON.parse(String(row.data ?? "{}")) as DeviceAlertBinding);
    } catch {
      // ignore malformed rows
    }
  }
  return bindings;
}

async function traccarFetch(env: UserAlertDispatchEnv, pathnameWithQuery: string) {
  const base = String(env.TRACCAR_BASE_URL ?? "").trim().replace(/\/$/, "");
  if (!base) return { ok: false, status: 0, body: null as unknown };
  const url = `${base}${pathnameWithQuery.startsWith("/") ? "" : "/"}${pathnameWithQuery}`;
  const headers: Record<string, string> = { accept: "application/json" };
  const token = String(env.TRACCAR_TOKEN ?? "").trim();
  const user = String(env.TRACCAR_USERNAME ?? "").trim();
  const pass = String(env.TRACCAR_PASSWORD ?? "").trim();
  if (token) headers.authorization = `Bearer ${token}`;
  else if (user && pass) headers.authorization = `Basic ${btoa(`${user}:${pass}`)}`;
  const response = await fetch(url, { headers });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { ok: response.ok, status: response.status, body };
}

async function geofenceNameById(env: UserAlertDispatchEnv, geofenceId: number): Promise<string> {
  // Traccar ignores an id filter on /api/geofences, so the list is searched by id.
  const resp = await traccarFetch(env, "/api/geofences?all=true").catch(() => null);
  const row = Array.isArray(resp?.body)
    ? (resp!.body as Record<string, unknown>[]).find((item) => Number(item?.id) === geofenceId)
    : undefined;
  return String(row?.name ?? "").trim();
}

async function findAssetsByImei(env: UserAlertDispatchEnv, tenantId: string, imei: string) {
  const needle = String(imei ?? "").trim();
  if (!needle) return [] as Record<string, unknown>[];
  const result = await env.VIVI_D1.prepare(
    "SELECT data FROM assets WHERE tenant_id = ?1 AND data LIKE ?2 ORDER BY updated_at DESC"
  )
    .bind(tenantId, `%"imei":"${needle}"%`)
    .all();
  const assets: Record<string, unknown>[] = [];
  for (const row of result.results ?? []) {
    try {
      const parsed = JSON.parse(String((row as { data?: string }).data)) as Record<string, unknown>;
      if (String(parsed.imei ?? "").trim() === needle) assets.push(parsed);
    } catch {
      // ignore malformed rows
    }
  }
  return assets;
}

function bindingMatchesEvent(
  binding: DeviceAlertBinding,
  notificationName: string,
  asset: Record<string, unknown>,
  driverName: string
) {
  return bindingCoversSiteEvent(binding, notificationName, String(asset.site ?? "").trim()) && alertSelectionAllows(binding, asset, driverName);
}

function buildEmailEventFromContext(input: {
  asset: Record<string, unknown>;
  notificationName: string;
  eventTime: string;
  position?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  /** The library event that fired: its limit is shown when the event carries none. */
  libraryRow?: ServerLibraryRow;
  timeZoneSettings?: SiteTimeZoneSettings | null;
  googleMapsApiKey?: string;
}): DeviceAlertEmailEvent {
  const asset = input.asset;
  const position = input.position ?? {};
  const attrs = input.attributes ?? {};
  const posAttrs = (position.attributes && typeof position.attributes === "object"
    ? position.attributes
    : {}) as Record<string, unknown>;
  // `speedKph` is km/h already; Traccar's `speed` is always knots.
  const exactKph = eventSpeedKph({
    speedKph: attrs.speedKph ?? position.speedKph ?? undefined,
    speed: attrs.speed ?? position.speed ?? posAttrs.speed ?? undefined
  });
  const speedKph = exactKph === undefined ? undefined : Math.round(exactKph);
  const speedText = speedKph != null ? `${speedKph} km/h` : undefined;
  const course = Number(position.course ?? position.heading ?? attrs.course ?? NaN);
  const heading = formatCompassHeading(course);
  const latitude = Number(attrs.latitude ?? attrs.lat ?? position.latitude ?? position.lat);
  const longitude = Number(attrs.longitude ?? attrs.lng ?? attrs.lon ?? position.longitude ?? position.lng ?? position.lon);
  const locationName = String(
    attrs.geofenceName
    ?? attrs.locationName
    ?? attrs.address
    ?? attrs.location
    ?? position.address
    ?? posAttrs.address
    ?? posAttrs.geofenceName
    ?? ""
  ).trim();
  const eventValue = resolveNotificationValue({
    notificationName: input.notificationName,
    actualSpeed: speedText,
    speedKph,
    attributes: { ...posAttrs, ...attrs },
    locationName
  });

  return {
    organisationName: resolveAssetOrganisation(asset),
    siteName: String(asset.site ?? "").trim() || undefined,
    assetDescription: String(asset.assetDescription ?? asset.description ?? asset.name ?? "Asset").trim(),
    registrationNumber: resolveAssetRegistration(asset),
    assetId: resolveSystemAssetId(asset),
    driverName: String(asset.driverName ?? asset.driver ?? asset.assignedDriver ?? "Unknown").trim() || "Unknown",
    notificationName: input.notificationName,
    eventDateTime:
      formatNotificationDateTime(input.eventTime, String(asset.site ?? "").trim(), input.timeZoneSettings)
      || input.eventTime,
    eventValue: eventValue || undefined,
    locationName: locationName || undefined,
    latitude: Number.isFinite(latitude) ? latitude : undefined,
    longitude: Number.isFinite(longitude) ? longitude : undefined,
    actualSpeed: speedText,
    speedLimit: speedLimitText(eventSpeedLimitKph(attrs, input.libraryRow)),
    heading,
    mapImageUrl: buildAlertMapImageUrl(latitude, longitude, input.googleMapsApiKey)
  };
}

/** Separate from the user-alert marker so neither dispatcher hides the other's event. */
const deviceAlertDedupeKey = (tenantId: string, eventId: number) => `${alertDedupeKey(tenantId, eventId)}:device`;

/**
 * Names this event may be monitored under. Alerts store the library description
 * (e.g. "Speeding"), while Traccar only reports a type (e.g. deviceOverspeed):
 * - an event that names itself (alarm / description attribute) uses that name;
 * - otherwise every library rule of the same Traccar type is a candidate (an
 *   unnamed alarm is shared by many rows, so it never borrows one);
 * - the raw type and an explicit name are kept for bindings that store those.
 */
export function deviceAlertNotificationNames(input: {
  eventType: string;
  attributes?: Record<string, unknown>;
  rules?: Array<Pick<ViviNotificationRule, "traccarType" | "description">>;
  explicitName?: string;
}): string[] {
  const names: string[] = [];
  const add = (value: unknown) => {
    const name = String(value ?? "").trim();
    if (name && !names.some((existing) => existing.toLowerCase() === name.toLowerCase())) names.push(name);
  };
  const attrs = input.attributes ?? {};
  const named = String(attrs.alarm ?? attrs.description ?? "").trim();
  add(input.explicitName);
  if (named) add(named);
  else if (input.eventType !== "alarm") {
    for (const rule of input.rules ?? []) {
      if (rule.traccarType === input.eventType) add(rule.description);
    }
  }
  add(attrs.message);
  add(input.eventType);
  return names;
}

export async function dispatchDeviceAlertEmailsForTraccarEvent(
  env: UserAlertDispatchEnv,
  input: {
    tenantId: string;
    traccarEvent: { id?: number; type?: string; eventTime?: string; deviceId?: number; positionId?: number; attributes?: Record<string, unknown> };
    notificationName?: string;
    rules?: ViviNotificationRule[];
    /** Fired by Vivitel's own rule evaluation (ServerAlertEngine) or the Streamax platform, not by a Traccar event. */
    serverRule?: boolean;
    /** The device, when it is not on Traccar. */
    device?: { uniqueId: string; name?: string };
    /** Every Vivi notification the event stands for, when there is more than one. */
    notificationNames?: string[];
  }
): Promise<{ dispatched: boolean; emailed: number; reason?: string }> {
  const tenantId = String(input.tenantId ?? "").trim();
  const deviceId = Number(input.traccarEvent.deviceId);
  const eventId = Number(input.traccarEvent.id);
  const eventTime = String(input.traccarEvent.eventTime ?? new Date().toISOString()).trim();
  if (!tenantId || !Number.isFinite(deviceId) || deviceId <= 0) {
    return { dispatched: false, emailed: 0, reason: "missing tenant or device" };
  }
  if (Number.isFinite(eventId) && eventId > 0) {
    const alreadySent = await env.ViviTEL.get(deviceAlertDedupeKey(tenantId, eventId));
    if (alreadySent) return { dispatched: false, emailed: 0, reason: "already sent to the people added on this alert" };
  }

  const allBindings = await loadNotificationBindings(env, tenantId);
  const bindings = allBindings.filter(isDeviceAlertBinding);
  // A video is recorded for a notification even when nobody is told about it.
  const films = input.serverRule !== true && Boolean(env.recordAlertVideo) && allBindings.length > 0 && (await hasPairedCameras(env, tenantId).catch(() => false));
  if (!bindings.length && !films) return { dispatched: false, emailed: 0, reason: "no device alerts" };

  const deviceResp = input.device ? null : await traccarFetch(env, `/api/devices?id=${encodeURIComponent(String(deviceId))}`);
  const device: Record<string, unknown> | null =
    input.device ?? (Array.isArray(deviceResp?.body) ? (deviceResp!.body[0] as Record<string, unknown>) : null);
  const imei = String(device?.uniqueId ?? "").trim();
  const assets = await findAssetsByImei(env, tenantId, imei);
  const attrs = (input.traccarEvent.attributes ?? {}) as Record<string, unknown>;
  const eventType = String(input.traccarEvent.type ?? "").trim();
  const serverRule = input.serverRule === true;
  let rules = serverRule
    ? input.rules ?? []
    : input.rules ?? (await loadViviNotificationRules(env).catch(() => [] as ViviNotificationRule[]));
  if (!serverRule && rules.some((rule) => rule.locationAlert)) {
    // Location alerts: only the ones linked to this device whose location (and speed) the event is in.
    const geofenceId = Number((input.traccarEvent as any).geofenceId ?? attrs.geofenceId ?? attrs.geofence ?? 0);
    rules = locationRulesForEvent(rules, {
      tenantId,
      deviceId,
      type: eventType,
      geofenceId,
      geofenceName: geofenceId > 0 ? await geofenceNameById(env, geofenceId) : "",
      attributes: attrs
    });
  }
  const locationAlertByName = new Map(
    rules
      .filter((rule) => rule.locationAlert)
      .map((rule) => [String(rule.description ?? "").trim().toLowerCase(), rule] as const)
  );
  const candidateNames = serverRule
    ? (input.notificationNames ?? [input.notificationName]).map((name) => String(name ?? "").trim()).filter(Boolean)
    : deviceAlertNotificationNames({ eventType, attributes: attrs, rules, explicitName: input.notificationName });
  if (!candidateNames.length) return { dispatched: false, emailed: 0, reason: "missing notification name" };

  // The site's saved library, so built-in events match without Traccar notification rules.
  const libraryBySite = new Map<string, ServerLibraryRow[]>();
  for (const asset of assets) {
    const assetSite = String(asset.site ?? "").trim();
    if (!libraryBySite.has(assetSite)) {
      libraryBySite.set(assetSite, (await loadSiteNotificationLibrary(env, tenantId, assetSite)) as ServerLibraryRow[]);
    }
  }
  const namesForSite = (assetSite: string): string[] => {
    if (serverRule) return candidateNames;
    const library = libraryBySite.get(assetSite) ?? [];
    const serverOwned = new Set(
      library.filter(isServerEvaluatedLibraryRow).map((row) => String(row.description ?? "").trim().toLowerCase())
    );
    const native = library
      .filter((row) => nativeTraccarTypeForLibraryRow(row) === eventType)
      .map((row) => String(row.description ?? "").trim());
    // Custom (condition) alerts are evaluated by ServerAlertEngine; skipping them here
    // keeps one source per alert, so nobody is emailed twice.
    return [...candidateNames, ...native].filter(
      (name, index, all) =>
        name && !serverOwned.has(name.toLowerCase()) && all.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === index
    );
  };

  const eventNamesItself = Boolean(String(attrs.alarm ?? attrs.description ?? "").trim());
  const isGeofence = eventType === "geofenceEnter" || eventType === "geofenceExit";

  // Vivi's own rules ask for their video themselves.
  for (const asset of films ? assets.filter((row) => pairedCamera(row)) : []) {
    const assetSite = String(asset.site ?? "").trim();
    const library = libraryBySite.get(assetSite) ?? [];
    const recorded = namesForSite(assetSite).flatMap((name) => {
      const row = library.find((item) => String(item.description ?? "").trim().toLowerCase() === name.toLowerCase());
      const wanted = row && recordsVideo(row) && libraryNotificationIsAvailable(library, name) && allBindings.some((binding) => bindingCoversSiteEvent(binding, name, assetSite));
      return wanted ? [{ name, row }] : [];
    });
    // The same rule as for emails: an event that fits several notifications is not given one of their names.
    if (!recorded.length || (recorded.length > 1 && !eventNamesItself && !isGeofence)) continue;
    // Where the vehicle was at the event; its latest position may already be somewhere else.
    const positionId = Number(input.traccarEvent.positionId);
    const found = positionId > 0 ? await traccarFetch(env, `/api/positions?id=${positionId}`).catch(() => null) : null;
    const position = Array.isArray(found?.body) ? (found!.body[0] as Record<string, unknown> | undefined) : undefined;
    for (const { name, row } of recorded) {
      await env
        .recordAlertVideo!({ tenantId, asset, name, row, atMs: Date.parse(eventTime), position })
        .catch((error) => console.warn("Alert video failed:", name, error));
    }
  }

  const matches = (assets.length ? assets : []).flatMap((asset) => {
    const assetSite = String(asset.site ?? "").trim();
    const assetLabel = String(
      asset.assetDescription ?? asset.description ?? asset.registration ?? asset.name ?? device?.name ?? "Asset"
    ).trim();
    const driverName = String(asset.driverName ?? asset.driver ?? asset.assignedDriver ?? "Unknown").trim() || "Unknown";
    const names = namesForSite(assetSite);
    return bindings.flatMap((binding) => {
      const notificationName = names.find((name) =>
        bindingMatchesEvent(binding, name, asset, driverName)
      );
      return notificationName ? [{ binding, asset, assetLabel, driverName, notificationName }] : [];
    });
  });
  if (!matches.length) return { dispatched: false, emailed: 0, reason: "no matching device alert bindings" };
  // Several thresholds of one type (e.g. two speed alerts) cannot be told apart from an
  // unnamed event; do not email under the wrong alert's name.
  const matchedNames = new Set(matches.map((match) => match.notificationName.toLowerCase()));
  const allLocationAlerts = [...matchedNames].every((name) => locationAlertByName.has(name));
  if (matchedNames.size > 1 && !eventNamesItself && !isGeofence && !allLocationAlerts) {
    console.warn("Device alert skipped: event matches several alerts", { tenantId, eventType, names: [...matchedNames] });
    return { dispatched: false, emailed: 0, reason: "event does not name one site notification" };
  }

  // A server rule already carries the position that triggered it.
  const positionResp = serverRule
    ? null
    : await traccarFetch(env, `/api/positions?deviceId=${encodeURIComponent(String(deviceId))}&limit=1`);
  const position = Array.isArray(positionResp?.body) ? (positionResp!.body[0] as Record<string, unknown>) : undefined;
  const timeZoneSettings = await loadSiteTimeZoneSettings(env.ViviTEL, tenantId);

  const emailedRecipients = new Set<string>();
  const notifiedUsers = new Set<string>();
  const retryableEmailFailures: unknown[] = [];
  const resolveEmail = createRecipientEmailResolver(env);
  const eventKey = alertEmailEventKey({ ...input.traccarEvent, type: eventType });
  const emailTooOld = isAlertTooOldToEmail(eventTime);
  const textedNumbers = new Set<string>();
  const actedAssets = new Set<string>();
  const traccarSend = createTraccarSender(env);
  for (const { binding, asset, notificationName } of matches) {
    const assetSite = String(asset.site ?? "").trim();
    const siteLibrary = libraryBySite.get(assetSite) ?? [];
    // Location Alerts are not library rows: their channels come from the alert itself.
    const locationAlert = locationAlertByName.get(notificationName.toLowerCase());
    if (!locationAlert && !libraryNotificationIsAvailable(siteLibrary, notificationName)) continue;
    // The library row decides the channels: "Send active message" must be on, and only
    // the ticked channels are used (location alerts use Record → Alert). Same rule as user alerts.
    const libraryRow = siteLibrary.find(
      (row) => String(row.description ?? "").trim().toLowerCase() === notificationName.toLowerCase()
    );
    const resolvedDelivery = locationAlert
      ? locationAlert.delivery
      : resolveUserAlertDeliveryFromParameters(
          (libraryRow?.parameters ?? null) as Record<string, unknown> | null,
          { locationAlert: isGeofence }
        );
    const hasDeviceActions = Boolean(libraryRow && libraryRowDeviceActions(libraryRow as any).length);
    // Nothing to do: no channel ticked and no buzzer / relay action on the alert.
    if (!resolvedDelivery && !hasDeviceActions) continue;
    const delivery = resolvedDelivery ?? { email: false, inApp: false, sms: false };

    const emailEvent = buildEmailEventFromContext({
      asset,
      notificationName,
      eventTime,
      position,
      attributes: attrs,
      libraryRow,
      timeZoneSettings,
      googleMapsApiKey: env.GOOGLE_MAPS_API_KEY
    });
    if (!emailEvent.locationName) {
      emailEvent.locationName =
        (await reverseGeocodeLabel(emailEvent.latitude, emailEvent.longitude, env.GOOGLE_MAPS_API_KEY)) || undefined;
    }
    const mapAttachment = await buildAlertMapAttachment(emailEvent.latitude, emailEvent.longitude);
    if (mapAttachment) emailEvent.mapImageUrl = `cid:${mapAttachment.content_id}`;
    const subject = buildDeviceAlertEmailSubject(emailEvent);
    const messageTemplate = String(binding.message ?? "").trim();
    const messageTokens = Array.isArray(binding.messageTokens)
      ? binding.messageTokens.map((item) => String(item ?? "").trim()).filter(Boolean)
      : undefined;
    const emailOptions = messageTemplate || messageTokens?.length
      ? { messageTemplate, messageTokens }
      : undefined;
    const text = buildDeviceAlertEmailText(emailEvent, emailOptions);
    const html = buildDeviceAlertEmailHtml(emailEvent, emailOptions);

    for (const recipient of emailTooOld || !delivery.email ? [] : readBindingEmailRecipients(binding)) {
      const email = await resolveEmail(recipient);
      if (!email || emailedRecipients.has(email)) continue;
      try {
        const result = await sendAlertEmailOnce(env, {
          tenantId,
          eventKey,
          to: email,
          subject,
          text,
          html,
          attachments: mapAttachment ? [mapAttachment] : undefined
        });
        if (result !== "rejected") emailedRecipients.add(email);
      } catch (error) {
        // Continue with other recipients; this one is retried on the next poll.
        retryableEmailFailures.push(error);
        console.warn("Device alert email failed:", email, error);
      }
    }

    // SMS (library "SMS" tick) to every person on the alert with a mobile number.
    if (delivery.sms && !emailTooOld) {
      const smsText = buildAlertSmsText({
        notificationName,
        assetLabel: emailEvent.assetDescription || "Asset",
        eventTime: emailEvent.eventDateTime,
        location: emailEvent.locationName,
        speedKph: Number.parseFloat(String(emailEvent.actualSpeed ?? ""))
      });
      const people = [...(binding.emailRecipients ?? []), ...(binding.pushRecipients ?? [])];
      for (const person of people) {
        const mobile = String(person?.mobile ?? "").trim();
        if (!mobile || textedNumbers.has(mobile)) continue;
        textedNumbers.add(mobile);
        await sendAlertSmsOnce(env, { tenantId, eventKey, to: mobile, message: smsText });
      }
    }

    // Buzzer / relay actions for events Traccar raises (Vivitel's own rules time these
    // themselves, with their delays). Gated by the device binding's master switches.
    if (!serverRule && !emailTooOld && libraryRow && !actedAssets.has(String(asset.id ?? asset.imei ?? ""))) {
      actedAssets.add(String(asset.id ?? asset.imei ?? ""));
      const deviceBinding = await loadAssetDeviceBinding(env, tenantId, asset).catch(() => null);
      const allowed = allowedDeviceActions(deviceBinding);
      for (const action of libraryRowDeviceActions(libraryRow as any)) {
        if (!allowed.has(action.kind) || action.delayMs > 0) continue;
        await sendDeviceCommand(
          traccarSend,
          deviceId,
          digitalOutputCommand(action.output, true, action.seconds ?? CONTINUOUS_FALLBACK_SECONDS)
        );
      }
    }

    for (const recipient of delivery.inApp ? binding.pushRecipients ?? [] : []) {
      const userId = String(recipient.id ?? "").trim();
      if (!userId || userId.startsWith("contact-") || userId.includes("@") || notifiedUsers.has(userId)) continue;
      notifiedUsers.add(userId);
      const alertId = Number.isFinite(eventId) && eventId > 0 ? `traccar-event-${eventId}` : `traccar-event-${crypto.randomUUID()}`;
      await appendInAppAlert(env, {
        id: `${alertId}:${userId}`,
        tenantId,
        userId,
        eventLabel: notificationName,
        assetLabel: String(asset.assetDescription ?? asset.description ?? asset.name ?? "Asset").trim(),
        site: assetSite || undefined,
        message: text,
        severity: "warning",
        createdAt: eventTime,
        traccarEventId: Number.isFinite(eventId) ? eventId : undefined,
        traccarDeviceId: deviceId,
        channels: { inApp: true, email: emailedRecipients.size > 0 },
        read: false
      });
    }
  }

  if (retryableEmailFailures.length) {
    // Leave the event open so the next poll retries; people already emailed are skipped.
    throw new AlertEmailRetryableError(`${retryableEmailFailures.length} device alert email(s) failed; will retry`);
  }
  if ((emailedRecipients.size > 0 || notifiedUsers.size > 0) && Number.isFinite(eventId) && eventId > 0) {
    await env.ViviTEL.put(deviceAlertDedupeKey(tenantId, eventId), "1", { expirationTtl: 60 * 60 * 24 * 14 });
  }

  return {
    dispatched: emailedRecipients.size > 0 || notifiedUsers.size > 0,
    emailed: emailedRecipients.size,
    ...(emailedRecipients.size || notifiedUsers.size ? {} : { reason: "notification is not set or has no recipients" })
  };
}
