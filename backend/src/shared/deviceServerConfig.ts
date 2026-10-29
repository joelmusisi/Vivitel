/**
 * Device Health Status → "Read server IP": the command that asks a tracker which server
 * IP/domain and port it is set to. The reply comes back as a position/event `result`
 * attribute and is parsed on the page.
 *
 * Granted per role as the explicit button below; admins always have it.
 */
export const DEVICE_HEALTH_PAGE_PATH = "/Control/config/Vivi-d-Track-configuration";
export const READ_SERVER_IP_ACTION_PATH = `${DEVICE_HEALTH_PAGE_PATH}#read server ip`;

const COMMANDS: Record<string, string> = {
  // Teltonika FMB: 2004 = server domain/IP, 2005 = server port.
  teltonika: "getparam 2004;2005",
  // GT06 / Concox: replies "SERVER,0,<ip>,<port>,0#".
  gt06: "SERVER#",
  concox: "SERVER#"
};

/** Custom command text for the protocol, or null when the protocol has no readback command. */
export function buildServerConfigCommand(protocol: unknown): string | null {
  return COMMANDS[String(protocol ?? "").trim().toLowerCase()] ?? null;
}

export const SERVER_CONFIG_PROTOCOLS = Object.keys(COMMANDS);
