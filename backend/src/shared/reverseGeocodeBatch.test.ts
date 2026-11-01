import { describe, expect, it } from "vitest";
import { normalizeGeocodePoints, resolveGeocodePoints } from "./reverseGeocodeBatch";

describe("normalizeGeocodePoints", () => {
  it("keeps valid points, drops invalid ones and de-duplicates by ~11 m key", () => {
    const points = normalizeGeocodePoints({
      points: [
        { lat: 0.07168, lon: 31.82679 },
        { lat: 0.071681, lng: 31.826791 },
        { latitude: "1.03572", longitude: "32.41935" },
        { lat: 95, lon: 10 },
        { lat: "x", lon: 1 },
        null
      ]
    });
    expect(points).toEqual([
      { lat: 0.07168, lon: 31.82679 },
      { lat: 1.03572, lon: 32.41935 }
    ]);
  });

  it("caps the number of points", () => {
    const raw = Array.from({ length: 80 }, (_, i) => ({ lat: i / 10, lon: 30 }));
    expect(normalizeGeocodePoints({ points: raw }, 50)).toHaveLength(50);
  });
});

describe("resolveGeocodePoints", () => {
  it("resolves every point within the concurrency limit and tolerates failures", async () => {
    let active = 0;
    let peak = 0;
    const resolve = async (lat: number) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      if (lat === 2) throw new Error("boom");
      return ` Place ${lat} `;
    };
    const points = [0, 1, 2, 3, 4, 5].map((lat) => ({ lat, lon: 30 }));
    const results = await resolveGeocodePoints(points, resolve, 2);
    expect(peak).toBeLessThanOrEqual(2);
    expect(results.map((row) => row.name)).toEqual(["Place 0", "Place 1", "", "Place 3", "Place 4", "Place 5"]);
  });
});
