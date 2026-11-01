import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({
  getApiKey: () => "session-token",
  getTenantId: () => "tenant-a",
  readPrincipalIdentity: () => ({ userId: "user-1" })
}));
vi.mock("./regionServers", () => ({ isLoopbackHost: () => false, readRememberedRegion: () => "" }));
vi.mock("./tenantContext", () => ({ readActiveSiteName: () => "Depot", readActiveTenantId: () => "tenant-a" }));

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  addEventListener() {}
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  drop() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }
}

describe("realtime WebSocket reconnect", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("window", {
      location: { hostname: "za.vivitelematics.ca", origin: "https://za.vivitelematics.ca" },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      addEventListener: () => undefined
    });
    vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("spreads reconnects out with jitter", async () => {
    const { jitteredReconnectDelay } = await import("./realtimeWs");
    expect(jitteredReconnectDelay(1_000, () => 0)).toBe(500);
    expect(jitteredReconnectDelay(1_000, () => 1)).toBe(1_000);
    expect(jitteredReconnectDelay(30_000, () => 0.5)).toBe(22_500);
  });

  it("connects through the Worker host and re-subscribes with the site after a drop", async () => {
    const { RealtimeWsClient } = await import("./realtimeWs");
    const client = new RealtimeWsClient();
    client.subscribe({ channels: ["live"] });
    const first = FakeSocket.instances[0];
    const url = new URL(first.url);
    expect(url.origin).toBe("wss://api.vivitelematics.ca");
    expect(url.pathname).toBe("/ws");
    expect(url.searchParams.get("tenant")).toBe("tenant-a");
    first.open();
    expect(JSON.parse(first.sent[0])).toMatchObject({ type: "subscribe", channels: ["live"], site: "Depot" });

    // Stable socket dropped by a hub restart: back within about a second, same host.
    vi.advanceTimersByTime(20_000);
    first.drop();
    vi.advanceTimersByTime(1_000);
    const second = FakeSocket.instances[1];
    expect(second).toBeDefined();
    expect(new URL(second.url).origin).toBe("wss://api.vivitelematics.ca");
    second.open();
    expect(JSON.parse(second.sent[0])).toMatchObject({ type: "subscribe", site: "Depot" });
    client.stop();
  });

  it("keeps backing off when the hub accepts and then drops every socket", async () => {
    const { RealtimeWsClient } = await import("./realtimeWs");
    const client = new RealtimeWsClient();
    client.subscribe({ channels: ["live"] });
    const delays: number[] = [];
    let last = Date.now();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
      socket.open();
      socket.drop();
      const before = FakeSocket.instances.length;
      while (FakeSocket.instances.length === before) vi.advanceTimersByTime(100);
      delays.push(Date.now() - last);
      last = Date.now();
    }
    // 1 s, 1.7 s, 2.9 s, 4.9 s: never stuck retrying every second.
    expect(delays[3]).toBeGreaterThan(delays[0] * 3);
    // After three short-lived sockets the client also tries the next Worker host.
    expect(FakeSocket.instances[FakeSocket.instances.length - 1].url).toContain("vivi-telematics-api.bwena.workers.dev");
    client.stop();
  });
});
