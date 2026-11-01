import { describe, expect, it, vi } from "vitest";
import {
  createReportPlaceResolver,
  fallbackPlaceLabel,
  formatUnknownPlace,
  loadPlaceCache,
  looksLikeCoordinates,
  pickPlaceName,
  placeKey,
  savePlaceCache
} from "./reportLocations";

describe("pickPlaceName", () => {
  it("rejects coordinate text in any common form", () => {
    for (const text of ["0.07168, 31.82679", "-1.2,36.8", "0.0717°N, 31.8268°E", "(0.07168 31.82679)", "  ", "—"]) {
      expect(pickPlaceName(text)).toBe("");
    }
    expect(looksLikeCoordinates("0.07168, 31.82679")).toBe(true);
  });

  it("keeps real place names", () => {
    expect(pickPlaceName(" Kampala Road, Kampala ")).toBe("Kampala Road, Kampala");
    expect(pickPlaceName("Plot 12, Jinja")).toBe("Plot 12, Jinja");
  });
});

describe("fallback labels", () => {
  it("never returns bare lat/lon", () => {
    const label = formatUnknownPlace({ lat: -0.07168, lng: 31.82679 });
    expect(label).toBe("Unknown place (0.0717°S, 31.8268°E)");
    expect(looksLikeCoordinates(label)).toBe(false);
  });

  it("uses the closest known place within the radius", () => {
    const cache = new Map([
      [placeKey(0.3476, 32.5825), "Kampala"],
      [placeKey(0.4244, 33.2042), "Jinja"]
    ]);
    expect(fallbackPlaceLabel({ lat: 0.35, lng: 32.58 }, cache)).toBe("Near Kampala");
    expect(fallbackPlaceLabel({ lat: 2.0, lng: 31.0 }, cache)).toMatch(/^Unknown place \(/);
  });
});

describe("createReportPlaceResolver", () => {
  it("prefers the source address, de-duplicates points and batches lookups", async () => {
    const batch = vi.fn(async (points: Array<{ lat: number; lng: number }>) =>
      new Map(points.map((p) => [placeKey(p.lat, p.lng), `Place ${p.lat}`] as [string, string])));
    const single = vi.fn(async () => "");
    const resolver = createReportPlaceResolver({ lookups: { batch, single }, batchSize: 2 });

    const labels = await Promise.all([
      resolver.resolve("Depot Gate", 1, 1),
      resolver.resolve("0.07168, 31.82679", 0.07168, 31.82679),
      resolver.resolve("", 0.071681, 31.826791),
      resolver.resolve(undefined, 1.03572, 32.41935),
      resolver.resolve(undefined, 0.21106, 32.54175),
      resolver.resolve(undefined, null, null)
    ]);

    expect(labels).toEqual(["Depot Gate", "Place 0.07168", "Place 0.07168", "Place 1.03572", "Place 0.21106", "—"]);
    expect(single).not.toHaveBeenCalled();
    const looked = batch.mock.calls.flatMap(([points]) => points);
    expect(looked).toHaveLength(3);
    expect(batch.mock.calls.every(([points]) => points.length <= 2)).toBe(true);
  });

  it("falls back to single lookups when the batch route is unavailable", async () => {
    const batch = vi.fn(async () => {
      throw new Error("404");
    });
    const single = vi.fn(async (lat: number) => (lat > 1 ? "Mukono" : ""));
    const cache = new Map<string, string>();
    const resolver = createReportPlaceResolver({ lookups: { batch, single }, cache });

    const [named, nearby] = await Promise.all([
      resolver.resolve("", 1.0001, 32.0),
      resolver.resolve("", 0.999, 32.0)
    ]);
    expect(named).toBe("Mukono");
    expect(nearby).toBe("Near Mukono");
    expect(batch).toHaveBeenCalledTimes(1);
    expect(cache.get(placeKey(1.0001, 32.0))).toBe("Mukono");
  });

  it("stops looking up after the deadline but still returns readable labels", async () => {
    let clock = 0;
    const single = vi.fn(async () => "Somewhere");
    const resolver = createReportPlaceResolver({ lookups: { single }, deadlineMs: 10, now: () => clock });
    clock = 50;
    const label = await resolver.resolve("", 0.07168, 31.82679);
    expect(single).not.toHaveBeenCalled();
    expect(label).toBe("Unknown place (0.0717°N, 31.8268°E)");
  });

  it("reuses cached names without any lookup", async () => {
    const single = vi.fn(async () => "Other");
    const cache = new Map([[placeKey(0.07168, 31.82679), "Mityana"]]);
    const resolver = createReportPlaceResolver({ lookups: { single }, cache });
    expect(await resolver.resolve("", 0.07168, 31.82679)).toBe("Mityana");
    expect(single).not.toHaveBeenCalled();
  });
});

describe("place cache persistence", () => {
  it("round-trips names and drops coordinate junk", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    savePlaceCache(storage, new Map([["0.0717,31.8268", "Mityana"], ["1.0000,32.0000", "1.0, 32.0"]]));
    expect(Array.from(loadPlaceCache(storage).entries())).toEqual([["0.0717,31.8268", "Mityana"]]);
  });
});
