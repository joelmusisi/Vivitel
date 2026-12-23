import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  loadDeviceCommandInfo,
  loadDeviceEvents,
  loadDevicePositions,
  sendDeviceHealthCommand,
  type DeviceCommandInfo
} from "../utils/deviceHealthStatusApi";
import { findCommandReply, formatDeviceTime } from "../utils/deviceHealthStatus";

type CommandDef = { key: string; label: string; help: string; risk?: string };

const COMMANDS: CommandDef[] = [
  { key: "restart", label: "Restart device", help: "Reboots the tracker. Its settings stay as they are.", risk: "The tracker is offline for a minute or two." },
  { key: "status", label: "Read status", help: "Asks for the network and connection status." },
  { key: "version", label: "Read version", help: "Asks for the device's software version." },
  { key: "settings", label: "Read APN and server settings", help: "Asks which APN and server the tracker is set to." },
  { key: "server_read", label: "Read server settings", help: "Asks only for the server address and port." },
  { key: "gps", label: "Read GPS", help: "Asks for the current GPS position." },
  { key: "inputs", label: "Read inputs", help: "Asks for the analogue and digital input values." },
  { key: "apn", label: "Set APN", help: "Sets the SIM card's mobile data access point.", risk: "A wrong APN cuts the tracker's data connection. After that only an SMS or a visit can fix it." },
  { key: "server", label: "Set server", help: "Sets where the tracker sends its data.", risk: "The tracker leaves this system if the address or port is wrong. After that only an SMS or a visit can bring it back." },
  { key: "factory", label: "Reset to factory settings", help: "Erases the tracker's settings.", risk: "The APN and server settings are erased, so the tracker stops reporting until it is set up again." },
  { key: "custom", label: "Other command", help: "Type any command from the device's manual.", risk: "The command is sent exactly as typed. Check it against the device's manual." }
];

const REPLY_POLL_MS = 5_000;
const REPLY_WAIT_MS = 3 * 60_000;

type Sent = { label: string; at: number; channel: "data" | "sms"; queued: boolean; reply: string; replyAt: number | null; timedOut: boolean };

type Props = { imei: string; deviceId: number | string; timeZone: string };

/** Ready-made commands for one tracker, over its data connection or by SMS, with the tracker's own reply. */
export default function DeviceCommandsPanel({ imei, deviceId, timeZone }: Props) {
  const [info, setInfo] = useState<DeviceCommandInfo | null>(null);
  const [infoError, setInfoError] = useState("");
  const [commandKey, setCommandKey] = useState("status");
  const [channel, setChannel] = useState<"data" | "sms">("data");
  const [params, setParams] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<Sent | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadInfo = useCallback(async () => {
    const result = await loadDeviceCommandInfo(imei);
    if (!mounted.current) return;
    setInfo(result.info);
    setInfoError(result.error);
  }, [imei]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const available = useMemo(() => COMMANDS.filter((item) => info?.commands.includes(item.key)), [info]);
  const command = available.find((item) => item.key === commandKey) ?? available[0];
  const smsBlocked = !info?.smsReady
    ? "SMS is not connected on this server yet. It needs an Africa's Talking account."
    : !info.phone
      ? "This device has no SIM number saved."
      : "";

  // The tracker answers over data; the reply arrives as a packet or event after the command.
  const waitingSince = sent && sent.channel === "data" && !sent.reply && !sent.timedOut ? sent.at : null;
  useEffect(() => {
    if (waitingSince === null) return;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const from = new Date(waitingSince - 5_000).toISOString();
        const to = new Date(Date.now() + 60_000).toISOString();
        const [positions, events] = await Promise.all([loadDevicePositions(deviceId, from, to), loadDeviceEvents([deviceId], from, to)]);
        const reply = findCommandReply(positions, events, waitingSince);
        if (!mounted.current) return;
        if (reply) setSent((current) => (current?.at === waitingSince ? { ...current, reply: reply.text, replyAt: reply.at } : current));
        else if (Date.now() - waitingSince > REPLY_WAIT_MS) {
          setSent((current) => (current?.at === waitingSince ? { ...current, timedOut: true } : current));
        }
      } finally {
        busy = false;
      }
    }, REPLY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waitingSince, deviceId]);

  if (infoError) return <div className="device-health-error">⚠ {infoError}</div>;
  if (!info) return <div className="dhs-muted">Loading…</div>;
  if (!command) return <div className="dhs-muted">There are no ready-made commands for this device type ({info.protocol || "unknown"}).</div>;

  const setParam = (key: string, value: string) => {
    setConfirming(false);
    setParams((current) => ({ ...current, [key]: value }));
  };
  const field = (key: string, label: string, placeholder = "", type = "text") => (
    <label className="dhs-command-field" key={key}>
      {label}
      <input type={type} autoComplete="off" placeholder={placeholder} value={params[key] ?? ""} onChange={(event) => setParam(key, event.target.value)} />
    </label>
  );

  const send = async () => {
    if (command.risk && !confirming) {
      setError("");
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setSending(true);
    setError("");
    const at = Date.now();
    const result = await sendDeviceHealthCommand({ imei, command: command.key, channel, params });
    if (!mounted.current) return;
    setSending(false);
    if (!result.ok) {
      setError(result.error || "The command was not sent.");
      return;
    }
    setSent({ label: command.label, at, channel, queued: Boolean(result.queued), reply: "", replyAt: null, timedOut: false });
  };

  const sentState = !sent
    ? ""
    : sent.reply
      ? `The device replied at ${formatDeviceTime(sent.replyAt, timeZone)}:`
      : sent.channel === "sms"
        ? "The SMS was accepted by the mobile network. The device answers by SMS, so its reply is not shown here."
        : sent.queued
          ? "The device is offline. The command is waiting and goes out when it reconnects."
          : sent.timedOut
            ? "Sent, but no reply after 3 minutes. Some commands, such as a restart, are not answered."
            : "Sent. Waiting for the device to reply…";

  return (
    <div className="dhs-commands">
      <div className="dhs-command-form">
        <label className="dhs-command-field">
          Command
          <select
            value={command.key}
            onChange={(event) => {
              setConfirming(false);
              setError("");
              setCommandKey(event.target.value);
            }}
          >
            {available.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div className="dhs-muted">{command.help}</div>

        {command.key === "apn" && [field("apn", "APN", "internet"), field("user", "APN user (optional)"), field("password", "APN password (optional)")]}
        {command.key === "server" && [field("host", "Server IP or domain"), field("port", "Port")]}
        {command.key === "custom" && field("text", "Command text")}

        <div className="dhs-command-field" role="radiogroup" aria-label="Send by">
          Send by
          <label>
            <input type="radio" name="dhs-channel" checked={channel === "data"} onChange={() => { setConfirming(false); setChannel("data"); }} /> Data connection
          </label>
          <label>
            <input type="radio" name="dhs-channel" disabled={Boolean(smsBlocked)} checked={channel === "sms"} onChange={() => { setConfirming(false); setChannel("sms"); }} /> SMS
            {info.phone ? ` to ${info.phone}` : ""}
          </label>
          {smsBlocked && <span className="dhs-muted">{smsBlocked}</span>}
        </div>
        {channel === "sms" && info.family === "teltonika" && [
          field("smsLogin", "Device SMS login (if set)"),
          field("smsPassword", "Device SMS password (if set)", "", "password")
        ]}

        {confirming && <div className="device-health-error">⚠ {command.risk} Send "{command.label}" to {imei}?</div>}
        {error && <div className="device-health-error">⚠ {error}</div>}
        <div className="dhs-command-actions">
          <button type="button" className="btn primary" disabled={sending} onClick={() => void send()}>
            {sending ? "Sending…" : confirming ? "Yes, send" : "Send command"}
          </button>
          {confirming && (
            <button type="button" className="btn ghost" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          )}
        </div>
      </div>

      {sent && (
        <div className="dhs-command-result" role="status">
          <b>{sent.label}</b>
          <div>{sentState}</div>
          {sent.reply && <pre>{sent.reply}</pre>}
        </div>
      )}
    </div>
  );
}
