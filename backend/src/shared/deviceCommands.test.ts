import { afterEach, describe, expect, it, vi } from "vitest";
import { sendSms } from "./alertSms";
import { buildDeviceCommand as build, smsCommandText } from "./deviceCommands";

const text = (...args: Parameters<typeof build>) => {
  const result = build(...args);
  return result.ok ? result.text : `error: ${result.error}`;
};

describe("device commands", () => {
  it("uses each manufacturer's own command", () => {
    expect(text("teltonika", "restart")).toBe("cpureset");
    expect(text("GT06", "restart")).toBe("RESET#");
    expect(text("teltonika", "apn", { apn: "internet" })).toBe("setparam 2001:internet");
    expect(text("teltonika", "apn", { apn: "web.mtn", user: "u", password: "p" })).toBe("setparam 2001:web.mtn;2002:u;2003:p");
    expect(text("gt06", "apn", { apn: "internet" })).toBe("APN,internet#");
    expect(text("teltonika", "server", { host: "track.example.com", port: "5027" })).toBe("setparam 2004:track.example.com;2005:5027");
    expect(text("gt06", "server", { host: "track.example.com", port: "5023" })).toBe("SERVER,1,track.example.com,5023,0#");
    expect(text("gt06", "server", { host: "10.0.0.7", port: "5023" })).toBe("SERVER,0,10.0.0.7,5023,0#");
  });

  it("refuses values that could damage the device's settings", () => {
    for (const params of [{ host: "", port: "5027" }, { host: "a.com;2001:x", port: "5027" }, { host: "300.1.1.1", port: "5027" }, { host: "a.com", port: "0" }, { host: "a.com", port: "99999" }]) {
      expect(build("teltonika", "server", params).ok).toBe(false);
    }
    expect(build("teltonika", "apn", { apn: "x;2004:evil.com" }).ok).toBe(false);
    expect(build("gt06", "apn", { apn: "net", user: "a#b" }).ok).toBe(false);
    expect(build("gt06", "custom", { text: "RESET#\nFACTORY#" }).ok).toBe(false);
    expect(build("gt06", "gps").ok).toBe(false);
    expect(build("h02", "restart").ok).toBe(false);
  });

  it("puts the SMS login in front for Teltonika only", () => {
    expect(smsCommandText("teltonika", "cpureset")).toEqual({ ok: true, text: "  cpureset" });
    expect(smsCommandText("teltonika", "cpureset", { smsLogin: "a", smsPassword: "b" })).toEqual({ ok: true, text: "a b cpureset" });
    expect(smsCommandText("gt06", "RESET#")).toEqual({ ok: true, text: "RESET#" });
  });
});

describe("sendSms", () => {
  afterEach(() => vi.unstubAllGlobals());
  const env = { AFRICASTALKING_USERNAME: "vivi", AFRICASTALKING_API_KEY: "k" };
  const reply = (recipient: object) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ SMSMessageData: { Recipients: [recipient] } }))));

  it("keeps the leading spaces and returns the message id", async () => {
    reply({ statusCode: 101, status: "Success", messageId: "ATX1" });
    expect(await sendSms(env, "0772123456", "  cpureset")).toEqual({ ok: true, messageId: "ATX1", status: "Success" });
    const body = new URLSearchParams(String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body));
    expect(body.get("message")).toBe("  cpureset");
    expect(body.get("to")).toBe("+256772123456");
  });

  it("reports a refusal and a missing account", async () => {
    reply({ statusCode: 405, status: "InsufficientBalance" });
    expect(await sendSms(env, "0772123456", "x")).toEqual({ ok: false, error: "InsufficientBalance" });
    expect((await sendSms({}, "0772123456", "x")).ok).toBe(false);
  });
});
