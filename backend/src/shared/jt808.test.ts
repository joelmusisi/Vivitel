import { describe, expect, it } from "vitest";
import { decodeJt808Location } from "./jt808";

function locationBody(status: number, extras: Buffer[] = []) {
  const base = Buffer.alloc(28);
  base.writeUInt32BE(0, 0); // alarm
  base.writeUInt32BE(status, 4);
  base.writeUInt32BE(19_543_665, 8); // lat ×1e6
  base.writeUInt32BE(34_620_585, 12); // lon ×1e6
  base.writeUInt16BE(27, 16); // altitude
  base.writeUInt16BE(455, 18); // speed ×10
  base.writeUInt16BE(21, 20); // heading
  Buffer.from([26, 11, 4, 8, 53, 23]).copy(base, 22);
  return Buffer.concat([base, ...extras]);
}

describe("decodeJt808Location", () => {
  it("decodes ACC / fix status bits and the mileage, signal and satellite items", () => {
    const mileage = Buffer.from([0x01, 4, 0, 0, 0x30, 0x39]); // 12345 × 0.1 km
    const signal = Buffer.from([0x30, 1, 22]);
    const sats = Buffer.from([0x31, 1, 6]);
    const location = decodeJt808Location(locationBody(0b0111, [mileage, signal, sats]))!;
    expect(location.ignition).toBe(true);
    expect(location.valid).toBe(true);
    expect(location.lat).toBeLessThan(0); // bit 2 = south
    expect(location.odometerM).toBe(1_234_500);
    expect(location.rssi).toBe(22);
    expect(location.satellites).toBe(6);
    expect(location.speed).toBe(45.5);
    expect(location.timestamp).toBe("2026-11-04T08:53:23.000Z");
  });

  it("reports ignition off / no fix and leaves missing items undefined", () => {
    const location = decodeJt808Location(locationBody(0))!;
    expect(location.ignition).toBe(false);
    expect(location.valid).toBe(false);
    expect(location.odometerM).toBeUndefined();
    expect(location.rssi).toBeUndefined();
  });
});
