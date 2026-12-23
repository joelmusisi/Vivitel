import { describe, expect, it } from "vitest";
import {
  classifyHealth,
  collectColumns,
  compareCells,
  extractIccid,
  findServerConfig,
  findSilentGaps,
  findCommandReply,
  parseServerConfigReply,
  protocolPort,
  flattenRecord,
  imeiMatchesTokens,
  parseImeiList,
  NO_SITE_LABEL,
  summarizeSites,
  summarizeWindow,
  toCsv,
  trendOf
} from "./deviceHealthStatus";

const NOW = Date.parse("2026-10-29T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

describe("parseImeiList", () => {
  it("splits on newlines, commas, tabs and spaces, keeps order and drops duplicates", () => {
    const { imeis, rejected } = parseImeiList("350612073987654\n350612073987655, 350612073987654\t864993060123456 ");
    expect(imeis).toEqual(["350612073987654", "350612073987655", "864993060123456"]);
    expect(rejected).toEqual([]);
  });

  it("rejects registration numbers and too-short values", () => {
    const { imeis, rejected } = parseImeiList("T123ABC 12345 \"350612073987654\"");
    expect(imeis).toEqual(["350612073987654"]);
    expect(rejected).toEqual(["T123ABC", "12345"]);
  });

  it("matches exact IMEIs and partial digit runs", () => {
    expect(imeiMatchesTokens("350612073987654", [])).toBe(true);
    expect(imeiMatchesTokens("350612073987654", ["7654"])).toBe(true);
    expect(imeiMatchesTokens("350612073987654", ["111"])).toBe(false);
  });
});

describe("classifyHealth", () => {
  const base = { registered: true, silentAfterMs: 60 * 60_000, now: NOW };
  it("classifies by the newest of last communication and last position", () => {
    expect(classifyHealth({ ...base, lastCommunication: minutesAgo(2) })).toBe("online");
    expect(classifyHealth({ ...base, lastCommunication: minutesAgo(90), lastPosition: minutesAgo(5) })).toBe("online");
    expect(classifyHealth({ ...base, lastCommunication: minutesAgo(30) })).toBe("delayed");
    expect(classifyHealth({ ...base, lastCommunication: minutesAgo(61) })).toBe("silent");
  });

  it("separates never-seen and unregistered devices", () => {
    expect(classifyHealth({ ...base })).toBe("never");
    expect(classifyHealth({ ...base, registered: false, lastCommunication: minutesAgo(1) })).toBe("unregistered");
  });
});

describe("trendOf", () => {
  it("returns arrows outside the tolerance and flat inside it", () => {
    expect(trendOf(12.4, 12.1, { tolerance: 0.5 }).arrow).toBe("▬");
    expect(trendOf(13, 12, { tolerance: 0.5 })).toMatchObject({ direction: "up", arrow: "▲", delta: 1 });
    expect(trendOf(3, 5).direction).toBe("down");
    expect(trendOf(null, 5).direction).toBe("none");
  });

  it("supports a relative tolerance", () => {
    expect(trendOf(105, 100, { relative: 0.1 }).direction).toBe("flat");
    expect(trendOf(120, 100, { relative: 0.1 }).direction).toBe("up");
  });
});

describe("summarizeWindow", () => {
  const from = NOW - 60 * 60_000;
  const position = (minute: number, attributes: Record<string, unknown>, valid = true) => ({
    id: minute,
    protocol: "teltonika",
    fixTime: new Date(from + minute * 60_000 - 5_000).toISOString(),
    serverTime: new Date(from + minute * 60_000).toISOString(),
    valid,
    attributes
  });

  it("counts packets per half and trends signal, power and rate", () => {
    const positions = [
      position(5, { rssi: 5, power: 24.1, sat: 12 }),
      position(10, { rssi: 5, power: 24.0, sat: 11 }),
      position(15, { rssi: 4, power: 24.2 }, false),
      position(40, { rssi: 2, power: 11.9, sat: 6 })
    ];
    const stats = summarizeWindow(positions, [{ type: "deviceOnline" }, { type: "deviceOffline" }, { type: "deviceOnline" }], from, NOW);
    expect(stats.packets).toBe(4);
    expect(stats.packetsFirstHalf).toBe(3);
    expect(stats.packetsSecondHalf).toBe(1);
    expect(stats.invalidFixes).toBe(1);
    expect(stats.maxGapSec).toBe(25 * 60);
    expect(stats.avgDelaySec).toBe(5);
    expect(stats.rateTrend.direction).toBe("down");
    expect(stats.signalTrend.direction).toBe("down");
    expect(stats.powerTrend.direction).toBe("down");
    expect(stats.power.min).toBe(11.9);
    expect(stats.satellites.latest).toBe(6);
    expect(stats.protocols).toEqual(["teltonika"]);
    expect(stats.eventTypes).toEqual({ deviceOnline: 2, deviceOffline: 1 });
  });

  it("finds silent gaps including the window edges", () => {
    const gaps = findSilentGaps([position(5, {}), position(40, {})], from, NOW, 20 * 60_000, NOW);
    expect(gaps.map((gap) => Math.round(gap.durationMs / 60_000))).toEqual([35, 20]);
  });
});

describe("raw rows", () => {
  it("flattens every attribute without a whitelist and orders io columns numerically", () => {
    const rows = [
      flattenRecord({ id: 1, serverTime: "2026-10-29T10:00:00Z", attributes: { io200: 1, io21: 4, raw: "7878050100" } }),
      flattenRecord({ id: 2, protocol: "gt06", attributes: { io9: 2, alarm: "powerCut" } })
    ];
    expect(rows[0]["attr.raw"]).toBe("7878050100");
    expect(collectColumns(rows)).toEqual(["serverTime", "protocol", "id", "attr.alarm", "attr.raw", "attr.io9", "attr.io21", "attr.io200"]);
  });

  it("writes CSV with quoting", () => {
    expect(toCsv([{ a: "x,y", b: 'say "hi"' }, { a: 1 }])).toBe('a,b\r\n"x,y","say ""hi"""\r\n1,');
  });

  it("sorts numbers, dates and blanks sensibly", () => {
    expect([10, "9", 2].sort(compareCells)).toEqual([2, "9", 10]);
    expect(["2026-10-29T10:00:00Z", "2026-10-28T10:00:00Z"].sort(compareCells)[0]).toBe("2026-10-28T10:00:00Z");
    expect([null, 1].sort(compareCells)).toEqual([1, null]);
  });
});

describe("SIM ICCID and server port", () => {
  it("reads the decoded iccid attribute, else joins Teltonika IO 11 + IO 14", () => {
    expect(extractIccid({ iccid: "8925402101234567890" })).toBe("8925402101234567890");
    expect(extractIccid({ io11: 8925402101, io14: 234567890 })).toBe("8925402101234567890");
    expect(extractIccid({ rssi: 4 })).toBeNull();
    expect(extractIccid(undefined)).toBeNull();
  });

  it("maps protocols to the server port", () => {
    expect(protocolPort("gt06")).toBe(5023);
    expect(protocolPort("Teltonika")).toBe(5027);
    expect(protocolPort("unknown")).toBeNull();
  });

  it("keeps the newest ICCID seen in the window", () => {
    const from = NOW - 3600_000;
    const stats = summarizeWindow(
      [
        { id: 1, serverTime: new Date(from + 60_000).toISOString(), attributes: { iccid: "8925402100000000001" } },
        { id: 2, serverTime: new Date(from + 120_000).toISOString(), attributes: { iccid: "8925402100000000002" } },
        { id: 3, serverTime: new Date(from + 180_000).toISOString(), attributes: {} }
      ],
      [],
      from,
      NOW
    );
    expect(stats.iccid).toBe("8925402100000000002");
  });
});

describe("server IP readback replies", () => {
  it("parses Teltonika getparam replies", () => {
    expect(parseServerConfigReply("Param ID:2004 Value:204.168.172.4;Param ID:2005 Value:5027")).toEqual({ host: "204.168.172.4", port: 5027 });
    expect(parseServerConfigReply("Param ID:2004 Value:track.vivi.example")).toEqual({ host: "track.vivi.example", port: null });
  });

  it("parses GT06 SERVER replies and plain ip:port", () => {
    expect(parseServerConfigReply("SERVER,0,204.168.172.4,5023,0#")).toEqual({ host: "204.168.172.4", port: 5023 });
    expect(parseServerConfigReply("Connected to 10.0.0.7:5013 ok")).toEqual({ host: "10.0.0.7", port: 5013 });
    expect(parseServerConfigReply("OK")).toBeNull();
  });

  it("keeps the newest reply from positions and events", () => {
    const config = findServerConfig(
      [{ serverTime: "2026-10-29T10:00:00Z", attributes: { result: "SERVER,0,1.1.1.1,5023,0#" } }],
      [{ eventTime: "2026-10-29T11:00:00Z", type: "commandResult", attributes: { result: "SERVER,0,204.168.172.4,5023,0#" } }]
    );
    expect(config).toMatchObject({ host: "204.168.172.4", port: 5023 });
  });
});

describe("summarizeSites", () => {
  it("counts health per site, alphabetical with No site last", () => {
    const sites = summarizeSites([
      { site: "Kampala", health: "online" },
      { site: "", health: "never" },
      { site: "arusha", health: "silent" },
      { site: "Kampala", health: "silent" }
    ]);
    expect(sites.map((entry) => entry.site)).toEqual(["arusha", "Kampala", NO_SITE_LABEL]);
    expect(sites[1]).toMatchObject({ total: 2, counts: { online: 1, silent: 1, never: 0 } });
    expect(sites[2].counts.never).toBe(1);
  });
});

describe("findCommandReply", () => {
  const sentAt = Date.parse("2026-12-23T10:00:00Z");
  const event = (eventTime: string, result?: string) => ({ eventTime, type: "commandResult", attributes: result ? { result } : {} }) as any;

  it("takes the first answer after the command and ignores older ones", () => {
    const events = [event("2026-12-23T09:59:00Z", "old"), event("2026-12-23T10:00:40Z", "second"), event("2026-12-23T10:00:05Z")];
    const positions = [{ serverTime: "2026-12-23T10:00:20Z", attributes: { result: "Ver:03.27" } }] as any[];
    expect(findCommandReply(positions, events, sentAt)?.text).toBe("Ver:03.27");
    expect(findCommandReply([], [events[0], events[2]], sentAt)).toBeNull();
  });
});
