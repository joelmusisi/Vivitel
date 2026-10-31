import { describe, expect, it } from "vitest";
import { computeTraccarTrips, type StoredTraccarPosition } from "./traccarTrips";

const T0 = Date.parse("2026-10-22T06:00:00Z");
const SEC = 1_000;

/** Fix at `s` seconds; `odo` metres; ignition on/off; speed in knots. */
const fix = (s: number, ignition: boolean, speed: number, odo: number): StoredTraccarPosition => ({
  deviceId: 20,
  fixMs: T0 + s * SEC,
  lat: 0.3,
  lon: 32.5,
  speed,
  ignition,
  motion: ignition,
  totalDistance: odo
});

const iso = (s: number) => new Date(T0 + s * SEC).toISOString();

describe("computeTraccarTrips (ignition sessions with driving legs)", () => {
  it("keeps one trip through an ignition-off blip under 30 s, closes after 30 s off", () => {
    const trips = computeTraccarTrips([
      fix(0, true, 20, 0),
      fix(60, true, 20, 600),
      fix(70, false, 0, 600), // off 20 s
      fix(90, true, 15, 650),
      fix(150, true, 20, 1_300),
      fix(160, false, 0, 1_300), // off for 40 s -> trip ends at 160
      fix(200, false, 0, 1_300),
      fix(400, true, 20, 1_300), // new trip
      fix(460, true, 20, 2_000),
      fix(470, false, 0, 2_000),
      fix(520, false, 0, 2_000)
    ]);
    expect(trips).toHaveLength(2);
    expect(trips[0].startTime).toBe(iso(0));
    expect(trips[0].endTime).toBe(iso(160));
    expect(trips[0].distance).toBe(1_300);
    expect(trips[1].startTime).toBe(iso(400));
    expect(trips[1].distance).toBe(700);
  });

  it("splits driving legs on 30 s stationary with ignition on, keeping one trip", () => {
    const trips = computeTraccarTrips([
      fix(0, true, 0, 0), // ignition on, parked 60 s
      fix(60, true, 0, 0),
      fix(70, true, 20, 100), // leg 1
      fix(300, true, 25, 3_000),
      fix(310, true, 0, 3_050), // stopped with engine on for 90 s
      fix(400, true, 0, 3_050),
      fix(410, true, 20, 3_150), // leg 2
      fix(600, true, 22, 5_000),
      fix(610, true, 0, 5_020), // idle 2 min before switching off
      fix(730, true, 0, 5_020),
      fix(740, false, 0, 5_020),
      fix(800, false, 0, 5_020)
    ]);
    expect(trips).toHaveLength(1);
    const trip = trips[0];
    expect(trip.startTime).toBe(iso(0));
    expect(trip.endTime).toBe(iso(740));
    expect(trip.segments.map((s) => s.type)).toEqual(["idle", "moving", "idle", "moving", "idle"]);
    const legs = trip.segments.filter((s) => s.type === "moving");
    expect(legs.map((l) => [l.start, l.end, l.distance])).toEqual([
      [iso(60), iso(310), 3_050],
      [iso(400), iso(610), 5_020 - 3_050]
    ]);
    expect(trip.distance).toBe(5_020);
    expect(trip.movingDuration).toBe((250 + 210) * SEC);
    expect(trip.idleDuration).toBe(trip.duration - trip.movingDuration);
  });

  it("keeps a short traffic stop (under 30 s) inside the same leg", () => {
    const trips = computeTraccarTrips([
      fix(0, true, 20, 0),
      fix(100, true, 0, 1_000),
      fix(120, true, 0, 1_000), // 20 s at lights
      fix(125, true, 20, 1_050),
      fix(300, true, 20, 3_000),
      fix(310, false, 0, 3_000),
      fix(360, false, 0, 3_000)
    ]);
    expect(trips[0].segments.filter((s) => s.type === "moving")).toHaveLength(1);
  });

  it("treats a leg shorter than 100 m as standing and merges it with the stops around it", () => {
    const trips = computeTraccarTrips([
      fix(0, true, 20, 0),
      fix(200, true, 20, 3_000),
      fix(210, true, 0, 3_000), // stop 60 s
      fix(270, true, 0, 3_000),
      fix(280, true, 3, 3_040), // 60 m creep: drift, not driving
      fix(340, true, 0, 3_060),
      fix(400, true, 0, 3_060), // stop 60 s
      fix(410, true, 20, 3_100),
      fix(600, true, 20, 6_000),
      fix(610, false, 0, 6_000),
      fix(700, false, 0, 6_000)
    ]);
    expect(trips[0].segments.map((s) => s.type)).toEqual(["moving", "idle", "moving"]);
    expect(trips[0].segments[1]).toMatchObject({ start: iso(210), end: iso(400), distance: 0 });
    expect(trips[0].distance).toBe(3_000 + 6_000 - 3_060);
  });

  it("records ignition on without movement as a 0 km trip", () => {
    const trips = computeTraccarTrips([
      fix(0, true, 0, 10),
      fix(300, true, 0, 10),
      fix(600, true, 0, 10),
      fix(610, false, 0, 10),
      fix(700, false, 0, 10)
    ]);
    expect(trips).toHaveLength(1);
    expect(trips[0].distance).toBe(0);
    expect(trips[0].segments).toEqual([{ type: "idle", start: iso(0), end: iso(610), distance: 0 }]);
  });

  it("drops ignition noise shorter than 30 s without movement", () => {
    const trips = computeTraccarTrips([fix(0, false, 0, 10), fix(10, true, 0, 10), fix(20, false, 0, 10), fix(80, false, 0, 10)]);
    expect(trips).toEqual([]);
  });

  it("uses movement as ignition for devices without an ignition input", () => {
    const noIgn = (s: number, speed: number, odo: number) => ({ ...fix(s, true, speed, odo), ignition: null, motion: null });
    const trips = computeTraccarTrips([noIgn(0, 0, 0), noIgn(10, 20, 100), noIgn(200, 20, 2_000), noIgn(210, 0, 2_000), noIgn(260, 0, 2_000)]);
    expect(trips).toHaveLength(1);
    expect(trips[0].distance).toBe(2_000 - 100);
  });

  it("ends a trip at a long data gap", () => {
    const trips = computeTraccarTrips([fix(0, true, 20, 0), fix(300, true, 20, 3_000), fix(9_000, true, 20, 60_000), fix(9_300, true, 20, 63_000), fix(9_310, false, 0, 63_000), fix(9_400, false, 0, 63_000)]);
    expect(trips).toHaveLength(2);
    expect(trips[0].endTime).toBe(iso(300));
  });
});
