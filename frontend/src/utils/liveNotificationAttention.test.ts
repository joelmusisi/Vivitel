import { describe, expect, it } from "vitest";
import { computeAttentionAssets, matchSelectedNotification, noteMatchesAsset } from "./liveNotificationAttention";

const NOW = Date.parse("2026-10-28T21:05:00Z");
const MIN = 60_000;

const assets = [
  { id: "a-427", registration: "UA 427EC", assetDescription: "SHACKMAN UA 427EC" },
  { id: "a-165", registration: "UA 165EF", assetDescription: "SHACKMAN UA 165EF" },
  { id: "a-815", registration: "UA 815EC", assetDescription: "SHACKMAN UA 815EC" }
];

describe("noteMatchesAsset", () => {
  it("matches Traccar device names against the asset description", () => {
    expect(noteMatchesAsset({ asset: "UA 427EC" }, { id: "x", assetDescription: "SHACKMAN UA 427EC" })).toBe(true);
    expect(noteMatchesAsset({ asset: "UA427EC" }, { id: "x", registration: "UA 427EC" })).toBe(true);
    expect(noteMatchesAsset({ asset: "UA 427EC" }, { id: "x", assetDescription: "SHACKMAN UA 165EF" })).toBe(false);
  });

  it("ignores short labels that would match by accident", () => {
    expect(noteMatchesAsset({ asset: "UA" }, { id: "x", assetDescription: "SHACKMAN UA 427EC" })).toBe(false);
  });
});

describe("matchSelectedNotification", () => {
  it("matches Traccar ignition types to the selected library name", () => {
    const sel = [{ name: "Ignition Off", eventType: "ignitionOff", selectedAtMs: 0 }];
    expect(matchSelectedNotification({ event: "Ignition Off", traccarType: "ignitionOff" }, sel)).toBe(sel[0]);
    expect(matchSelectedNotification({ event: "Ignition On", traccarType: "ignitionOn" }, sel)).toBeNull();
  });

  it("matches geofence events", () => {
    const sel = [{ name: "Geofence Exited", eventType: "geofenceExit", selectedAtMs: 0 }];
    expect(matchSelectedNotification({ event: "Geofence Exited", traccarType: "geofenceExit" }, sel)).toBe(sel[0]);
  });
});

describe("computeAttentionAssets", () => {
  const selected = [
    { name: "Ignition Off", eventType: "ignitionOff", selectedAtMs: NOW - 10 * MIN },
    { name: "Ignition On", eventType: "ignitionOn", selectedAtMs: NOW - 10 * MIN }
  ];

  it("flags assets whose selected notification fired after selection", () => {
    const notes = [
      { asset: "UA 427EC", event: "Ignition Off", traccarType: "ignitionOff", timestamp: NOW - 3 * MIN },
      { asset: "UA 165EF", event: "Ignition Off", timestamp: NOW - 4 * MIN }
    ];
    const out = computeAttentionAssets(notes, selected, assets, NOW);
    expect([...out.keys()].sort()).toEqual(["a-165", "a-427"]);
  });

  it("ignores events from before the notification was selected", () => {
    const notes = [{ asset: "UA 815EC", event: "Ignition Off", traccarType: "ignitionOff", timestamp: NOW - 13 * MIN }];
    expect(computeAttentionAssets(notes, selected, assets, NOW).size).toBe(0);
  });

  it("ignores unselected notification types and expired events", () => {
    const notes = [
      { asset: "UA 427EC", event: "Geofence Entered", traccarType: "geofenceEnter", timestamp: NOW - 2 * MIN },
      { asset: "UA 427EC", event: "Ignition Off", timestamp: NOW - 40 * MIN }
    ];
    const longAgo = selected.map((sel) => ({ ...sel, selectedAtMs: NOW - 120 * MIN }));
    expect(computeAttentionAssets(notes, longAgo, assets, NOW).size).toBe(0);
  });

  it("returns nothing when no notification is selected", () => {
    const notes = [{ asset: "UA 427EC", event: "Ignition Off", timestamp: NOW - MIN }];
    expect(computeAttentionAssets(notes, [], assets, NOW).size).toBe(0);
  });
});
