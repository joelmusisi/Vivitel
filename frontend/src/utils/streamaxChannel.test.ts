import { describe, expect, it } from "vitest";
import { hasStreamaxCamera, liveChannelFor, paired808Camera } from "./streamaxChannel";

describe("camera beside a tracker", () => {
  it("is read from the platform of its model, while the serial number is the linked one", () => {
    const truck = { cameraSerial: "1234567890", videoDeviceSerial: "1234567890", videoPlatform: "808", videoDeviceId: "" };
    expect([paired808Camera(truck), hasStreamaxCamera(truck)]).toEqual(["1234567890", false]);
    expect(paired808Camera({ ...truck, cameraSerial: "1234567891" })).toBe("");
    expect(paired808Camera({ ...truck, videoPlatform: "streamax", videoDeviceId: "42" })).toBe("");
  });
});

describe("live video channel", () => {
  it("opens the view a Streamax button is named after", () => {
    const views = ["Forward", "DMS", "In cab", "External L", "External R"];
    expect(views.map((label, index) => liveChannelFor(true, index + 1, label))).toEqual([1, 3, 2, 4, 5]);
  });

  it("does not depend on the order or the spelling of the views", () => {
    const views = ["Road Cam", "Incab", "DMS"];
    expect(views.map((label, index) => liveChannelFor(true, index + 1, label))).toEqual([1, 2, 3]);
  });

  it("leaves every other camera on the button's own position", () => {
    expect(["Forward", "DMS", "In cab"].map((label, index) => liveChannelFor(false, index + 1, label))).toEqual([1, 2, 3]);
  });
});
