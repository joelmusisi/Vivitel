import { describe, expect, it } from "vitest";
import { canStamp, speedAt, stampText, type VideoStamp } from "./videoStamp";

const stamp: VideoStamp = { registration: "T472 DSX", fromMs: Date.parse("2026-12-11T13:49:24Z"), speeds: [{ at: -10, kph: 52 }, { at: 4, kph: 60 }], timeZone: "Africa/Dar_es_Salaam", zoneName: "EAT" };

describe("the stamp on a camera video", () => {
  it("shows registration, speed and local time of each moment", () => {
    expect(stampText(stamp, 0)).toBe("T472 DSX   52 km/h   11 Dec 2026 16:49:24 EAT");
    expect(stampText(stamp, 5)).toBe("T472 DSX   60 km/h   11 Dec 2026 16:49:29 EAT");
  });

  it("leaves the speed out when the vehicle reported none near that moment", () => {
    expect(stampText({ ...stamp, speeds: [] }, 0)).toBe("T472 DSX   11 Dec 2026 16:49:24 EAT");
    expect(speedAt([{ at: -90, kph: 52 }], 0)).toBeNull();
    expect(speedAt([{ at: 3, kph: 40 }], 0)).toBe(40);
  });

  it("is only for Vivi's own camera videos", () => {
    expect(canStamp("https://api.vivitelematics.ca/camera/clip/abc.def#t=0.5")).toBe(true);
    expect(canStamp("https://elsewhere.test/video.mp4")).toBe(false);
  });
});
