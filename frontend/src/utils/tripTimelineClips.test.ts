import { describe, expect, it } from "vitest";
import type { CameraClipItem } from "./cameraClips";
import { clipChannelName, clusterMomentsForRow, groupClipMoments, momentPanes } from "./tripTimelineClips";

const clip = (over: Partial<CameraClipItem>): CameraClipItem => ({
  id: over.id ?? `clip:${Math.random()}`,
  plate: "T418 DVY",
  deviceId: "cam1",
  at: new Date(over.atMs ?? 0).toISOString(),
  atMs: 0,
  url: "https://example.test/v.mp4",
  alarmType: "Driver not wearing seatbelt",
  site: "",
  driver: "",
  vehicleLabel: "",
  location: "",
  mediaKind: "video",
  names: ["Driver not wearing seatbelt"],
  ...over
});

const T = Date.UTC(2026, 11, 9, 9, 54, 38);

describe("trip timeline clips", () => {
  it("joins the channels and photo of one recording into one moment", () => {
    const moments = groupClipMoments([
      clip({ atMs: T, channel: 1 }),
      clip({ atMs: T + 2000, channel: 2 }),
      clip({ atMs: T + 1000, channel: 1, mediaKind: "image" }),
      clip({ atMs: T + 60_000, channel: 1, names: ["Mobile phone distraction"] }),
      clip({ atMs: T, channel: 1, deviceId: "cam2" })
    ]);
    expect(moments).toHaveLength(3);
    expect(moments[0].clips).toHaveLength(3);
    const panes = momentPanes(moments[0]);
    expect(panes.map((pane) => clipChannelName(pane.channel, 0))).toEqual(["Road", "In Cab"]);
    expect(panes[0].video && panes[0].photo).toBeTruthy();
  });

  it("keeps a driver event apart from a road event of the same second", () => {
    const moments = groupClipMoments([
      clip({ atMs: T, channel: 3, names: ["VIVI Phone Distraction"] }),
      clip({ atMs: T + 1000, channel: 1, names: ["VIVI Lane Departure Warning"] })
    ]);
    expect(moments.map((moment) => momentPanes(moment).map((pane) => pane.channel))).toEqual([[3], [1]]);
  });

  it("shares one icon between moments that would overlap on the row", () => {
    const start = T - 12 * 3_600_000;
    const end = T + 12 * 3_600_000;
    const moments = groupClipMoments([
      clip({ atMs: T }),
      clip({ atMs: T + 60_000 }),
      clip({ atMs: T + 120_000 }),
      clip({ atMs: T + 3 * 3_600_000 })
    ]);
    const clusters = clusterMomentsForRow(moments, start, end);
    expect(clusters.map((cluster) => cluster.moments.length)).toEqual([3, 1]);
  });
});
