import { describe, expect, it } from "vitest";
import { buildTripDetailLog } from "./tripDetailLog";

const at = (hhmmss: string) => `2026-10-24T${hhmmss}.000Z`;
const fmt = (iso: string) => iso.slice(11, 19);

describe("buildTripDetailLog", () => {
  const trip = {
    start: at("06:47:00"),
    end: at("07:19:20"),
    driver: "MUTEBI SHAFIQ",
    segments: [
      { type: "idle" as const, start: at("06:47:00"), end: at("06:48:00") },
      { type: "moving" as const, start: at("06:48:00"), end: at("06:52:00"), distanceKm: 0.33 },
      { type: "idle" as const, start: at("06:52:00"), end: at("07:04:00") },
      { type: "moving" as const, start: at("07:04:00"), end: at("07:08:00"), distanceKm: 0.32 },
      { type: "idle" as const, start: at("07:08:00"), end: at("07:19:20") }
    ]
  };

  it("lists the session in time order and numbers driving spans as trips", () => {
    const lines = buildTripDetailLog({
      fromMs: Date.parse(at("06:00:00")),
      toMs: Date.parse(at("08:00:00")),
      vehicle: "SHACKMAN UA 822EC",
      trips: [trip],
      events: [{ at: at("06:50:00"), name: "Over speeding", value: "43 km/h", location: "R10" }],
      formatTime: fmt,
      zoneLabel: "EAT"
    });
    expect(lines).toEqual([
      "Select Period: from 06:00:00 EAT until 08:00:00 EAT",
      "06:47:00 Trip start",
      "\tVehicle SHACKMAN UA 822EC",
      "\tDriver MUTEBI SHAFIQ",
      "06:48:00 End of standing, duration 0:01:00",
      "06:48:00 The vehicle departed",
      '06:50:00 Over speeding occurred  Value of 43 km/h at "R10"',
      "06:52:00 The vehicle stopped  Trip 1 distance of 0.33 km  Duration of 0:04:00",
      "07:04:00 End of standing, duration 0:12:00",
      "07:04:00 The vehicle departed",
      "07:08:00 The vehicle stopped  Trip 2 distance of 0.32 km  Duration of 0:04:00",
      "07:08:00 Standing with ignition on",
      "07:19:20 Trip end  Duration of 0:32:20  Distance of 0.65 km  (2 trips)"
    ]);
    expect(lines.join("\n")).not.toMatch(/\bLeg\b/);
  });

  it("only includes what falls inside the selected period", () => {
    const lines = buildTripDetailLog({
      fromMs: Date.parse(at("07:00:00")),
      toMs: Date.parse(at("07:06:00")),
      vehicle: "UA 822EC",
      trips: [trip],
      events: [],
      formatTime: fmt
    });
    expect(lines.slice(1)).toEqual(["07:04:00 End of standing, duration 0:12:00", "07:04:00 The vehicle departed"]);
  });

  it("says so when nothing happened", () => {
    const lines = buildTripDetailLog({ fromMs: 0, toMs: 1000, vehicle: "X", trips: [], events: [], formatTime: fmt });
    expect(lines[1]).toBe("No trips or notifications in this period.");
  });
});
