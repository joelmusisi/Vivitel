import { describe, expect, it } from "vitest";
import { streamRecordIsOnline } from "./liveStreamOnline";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

describe("streamRecordIsOnline", () => {
  it("is online when the camera says so", () => {
    expect(streamRecordIsOnline({ cameraStatus: "Online" })).toBe(true);
  });

  it("counts a parked asset that reported recently", () => {
    expect(streamRecordIsOnline({ lastSeen: minutesAgo(1), speed: 0 })).toBe(true);
  });

  it("is not online when the last report is old", () => {
    expect(streamRecordIsOnline({ lastSeen: minutesAgo(60 * 24 * 3), speed: 0 })).toBe(false);
  });

  it("is not online with no data", () => {
    expect(streamRecordIsOnline({})).toBe(false);
  });

  it("is not online when the camera is offline and there is no recent report", () => {
    expect(streamRecordIsOnline({ cameraStatus: "offline" })).toBe(false);
  });
});
