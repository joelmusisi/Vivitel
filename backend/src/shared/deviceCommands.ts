/**
 * Device Health → Commands: ready-made tracker commands, sent over the tracker's data
 * connection (Traccar) or by SMS (Africa's Talking).
 *
 * Teltonika: https://wiki.teltonika-gps.com/view/FMB_SMS/GPRS_Commands
 * GT06 / Concox: GT06N command list (http://nyomkovetogps.hu/img/pdf/GT06N_command_V2.pdf).
 *
 * Granted per role as an explicit button; admins always have it.
 */
import { DEVICE_HEALTH_PAGE_PATH } from "./deviceServerConfig";

export const SEND_COMMAND_ACTION_PATH = `${DEVICE_HEALTH_PAGE_PATH}#send device command`;

export type DeviceCommandKey =
  | "restart" | "status" | "version" | "settings" | "server_read" | "gps" | "inputs"
  | "apn" | "server" | "factory" | "custom";

export type DeviceCommandParams = Partial<
  Record<"apn" | "user" | "password" | "host" | "port" | "text" | "smsLogin" | "smsPassword", string>
>;

type Family = "teltonika" | "gt06";

const FAMILY: Record<string, Family> = { teltonika: "teltonika", gt06: "gt06", concox: "gt06" };

export const deviceCommandFamily = (protocol: unknown): Family | null =>
  FAMILY[String(protocol ?? "").trim().toLowerCase()] ?? null;

const FIXED: Record<Family, Partial<Record<DeviceCommandKey, string>>> = {
  teltonika: {
    restart: "cpureset",
    status: "getstatus",
    version: "getver",
    settings: "getparam 2001;2004;2005",
    server_read: "getparam 2004;2005",
    gps: "getgps",
    inputs: "getio",
    factory: "defaultcfg"
  },
  gt06: {
    restart: "RESET#",
    status: "STATUS#",
    version: "VERSION#",
    settings: "PARAM#",
    server_read: "SERVER#",
    factory: "FACTORY#"
  }
};

export const commandsForFamily = (family: Family): DeviceCommandKey[] => [
  ...(Object.keys(FIXED[family]) as DeviceCommandKey[]),
  "apn",
  "server",
  "custom"
];

/** SMS bodies above one segment are not reliably accepted by trackers. */
const MAX_COMMAND_CHARS = 160;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const HOSTNAME = /^(?=.{1,54}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
/** Characters that separate fields in the commands themselves are refused. */
const SAFE_VALUE = /^[^\s,;:#]{1,32}$/;

const trim = (value: unknown) => String(value ?? "").trim();

export type BuiltCommand = { ok: true; text: string } | { ok: false; error: string };

const fail = (error: string): BuiltCommand => ({ ok: false, error });

export function buildDeviceCommand(protocol: unknown, key: unknown, params: DeviceCommandParams = {}): BuiltCommand {
  const family = deviceCommandFamily(protocol);
  if (!family) return fail(`Commands are not available for protocol "${trim(protocol) || "unknown"}".`);

  let text = "";
  if (key === "apn") {
    const apn = trim(params.apn);
    const user = trim(params.user);
    const password = trim(params.password);
    if (!/^[a-z0-9._-]{1,32}$/i.test(apn)) return fail("Enter the APN name (letters, numbers, dots and dashes).");
    if ([user, password].some((value) => value && !SAFE_VALUE.test(value))) {
      return fail("The APN user and password cannot contain spaces or , ; : #");
    }
    if (family === "teltonika") {
      text = `setparam 2001:${apn}${user ? `;2002:${user}` : ""}${password ? `;2003:${password}` : ""}`;
    } else {
      text = user || password ? `APN,${apn},${user},${password}#` : `APN,${apn}#`;
    }
  } else if (key === "server") {
    const host = trim(params.host);
    const port = Number(trim(params.port));
    const isIp = IPV4.test(host);
    if (!isIp && !HOSTNAME.test(host)) return fail("Enter a valid server IP or domain.");
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("Enter a port between 1 and 65535.");
    text = family === "teltonika" ? `setparam 2004:${host};2005:${port}` : `SERVER,${isIp ? 0 : 1},${host},${port},0#`;
  } else if (key === "custom") {
    text = trim(params.text);
    if (!text) return fail("Type the command to send.");
    if (!/^[\x20-\x7e]+$/.test(text)) return fail("The command can only contain plain characters on one line.");
  } else {
    text = FIXED[family][key as DeviceCommandKey] ?? "";
    if (!text) return fail("This command is not available for this device.");
  }
  return text.length > MAX_COMMAND_CHARS ? fail(`The command is longer than ${MAX_COMMAND_CHARS} characters.`) : { ok: true, text };
}

/** Teltonika SMS need "<login> <password> <command>"; without a login that is two leading spaces. */
export function smsCommandText(protocol: unknown, text: string, params: DeviceCommandParams = {}): BuiltCommand {
  if (deviceCommandFamily(protocol) !== "teltonika") return { ok: true, text };
  const login = trim(params.smsLogin);
  const password = trim(params.smsPassword);
  if ([login, password].some((value) => /\s/.test(value))) return fail("The SMS login and password cannot contain spaces.");
  const full = `${login} ${password} ${text}`;
  return full.length > MAX_COMMAND_CHARS ? fail(`The SMS is longer than ${MAX_COMMAND_CHARS} characters.`) : { ok: true, text: full };
}
