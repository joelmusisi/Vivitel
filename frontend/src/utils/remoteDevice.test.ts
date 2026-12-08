import { describe, expect, it } from "vitest";
import { remoteDeviceId, remoteDeviceKind } from "./remoteDevice";

describe("remote actions", () => {
  it("knows which cameras take a restart", () => {
    expect(remoteDeviceKind({ devicePlatform: "808" }, false)).toBe("808");
    expect(remoteDeviceKind({ standaloneMode: "yes", cameraSerial: "020262202629" }, false)).toBe("808");
    expect(remoteDeviceKind({ id: "cms808:020262202629", standaloneMode: "yes", cameraId: "020262202629" }, false)).toBe("808");
    expect(remoteDeviceKind({ id: "a1", hasCamera: "yes" }, true)).toBe("808");
  });

  it("never takes a Streamax camera for an 808 one", () => {
    expect(remoteDeviceKind({ devicePlatform: "streamax", standaloneMode: "yes" }, false)).toBe("streamax");
  });

  it("leaves VIVI cameras on their own settings queue", () => {
    expect(remoteDeviceKind({ id: "c1", hasCamera: "yes" }, false)).toBe("vivi");
    // The page marks every unbound camera as standalone.
    expect(remoteDeviceKind({ cameraId: "c1", standaloneMode: "yes" }, false)).toBe("vivi");
  });

  it("uses the camera's own ID", () => {
    expect(remoteDeviceId({ cameraSerial: "cms808:0202", deviceId: "9" })).toBe("0202");
    expect(remoteDeviceId({ cameraSerial: "-", deviceId: "9" })).toBe("9");
    expect(remoteDeviceId({ cameraSerial: "-", deviceId: "-" })).toBe("");
  });
});
