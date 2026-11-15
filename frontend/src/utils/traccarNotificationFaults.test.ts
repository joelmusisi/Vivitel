import { describe, expect, it } from "vitest";
import {
  describeNotificationFault,
  findNotificationFaults,
  invalidNotificatorChannels,
  parseNotificatorChannels
} from "./traccarNotificationFaults";

const enabled = new Set(["web", "mail", "command"]);

describe("parseNotificatorChannels matches Traccar's split", () => {
  it("reads an empty value as one blank channel", () => {
    expect(parseNotificatorChannels("")).toEqual([""]);
  });

  it("treats a missing value as no channels", () => {
    expect(parseNotificatorChannels(null)).toEqual([]);
    expect(parseNotificatorChannels(undefined)).toEqual([]);
  });

  it("drops trailing separators but keeps a leading blank", () => {
    expect(parseNotificatorChannels("web,")).toEqual(["web"]);
    expect(parseNotificatorChannels(",web")).toEqual(["", "web"]);
    expect(parseNotificatorChannels(",")).toEqual([]);
  });

  it("trims each channel", () => {
    expect(parseNotificatorChannels("web, mail")).toEqual(["web", "mail"]);
  });
});

describe("invalidNotificatorChannels", () => {
  it("flags a blank channel even when the server list is unknown", () => {
    expect(invalidNotificatorChannels("", null)).toEqual([""]);
  });

  it("flags a channel the server has not enabled", () => {
    expect(invalidNotificatorChannels("web,telegram", enabled)).toEqual(["telegram"]);
  });

  it("does not guess about named channels when the server list is unknown", () => {
    expect(invalidNotificatorChannels("telegram", null)).toEqual([]);
  });

  it("accepts valid channels", () => {
    expect(invalidNotificatorChannels("web,command", enabled)).toEqual([]);
  });
});

describe("findNotificationFaults", () => {
  it("marks a blank deviceOnline notification as dropping the device at login", () => {
    const [fault] = findNotificationFaults(
      [{ id: 7, type: "deviceOnline", description: "Status Online", notificators: "" }],
      enabled
    );
    expect(fault).toMatchObject({ id: 7, dropsAtLogin: true, badChannels: [""], always: false });
    expect(describeNotificationFault(fault)).toBe(
      "Status Online: invalid channel (blank), so the tracking server drops this device straight after every login."
    );
  });

  it("reports other event types without claiming a login drop", () => {
    const [fault] = findNotificationFaults([{ id: 8, type: "ignitionOn", description: "", notificators: "" }], enabled);
    expect(fault.dropsAtLogin).toBe(false);
    expect(describeNotificationFault(fault)).toBe(
      "ignitionOn: invalid channel (blank), so the tracking server throws an error each time ignitionOn fires."
    );
  });

  it("ignores healthy notifications", () => {
    expect(findNotificationFaults([{ id: 9, type: "deviceOnline", notificators: "web" }], enabled)).toEqual([]);
  });
});
