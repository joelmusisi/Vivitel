import { afterEach, describe, expect, it, vi } from "vitest";
import { clipFileName, saveClip } from "./saveClip";

const toast = vi.hoisted(() => vi.fn());
vi.mock("./toast", () => ({ showToast: toast }));

const clip = { url: "https://example.test/clip.mp4", plate: "UA 814EC", deviceId: "7", atMs: 1797093004000, mediaKind: "video" as const };
const stamp = { registration: "UA 814EC", timeZone: "Africa/Kampala", zoneName: "EAT" };

afterEach(() => {
  vi.unstubAllGlobals();
  toast.mockClear();
});

describe("saving a camera clip", () => {
  it("names the file after the vehicle, the view and the time", () => {
    expect(clipFileName(clip, "Road Cam")).toBe("UA814EC-RoadCam-1797093004000.mp4");
    expect(clipFileName({ ...clip, mediaKind: "image" }, "DMS")).toBe("UA814EC-DMS-1797093004000.jpg");
  });

  it("saves nothing and says so when the server sends an error or a page instead of the clip", async () => {
    const createElement = vi.fn();
    vi.stubGlobal("document", { createElement });
    for (const answer of [new Response(null, { status: 502 }), new Response("<html>", { headers: { "content-type": "text/html" } })]) {
      vi.stubGlobal("fetch", vi.fn(async () => answer));
      expect(await saveClip(clip, "Road Cam", stamp)).toBe(false);
    }
    expect(createElement).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(2);
  });

  it("saves the clip that was asked for", async () => {
    const link = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link });
    vi.stubGlobal("window", { setTimeout: vi.fn() });
    const fetched = vi.fn(async () => new Response("data", { headers: { "content-type": "video/mp4" } }));
    vi.stubGlobal("fetch", fetched);
    expect(await saveClip(clip, "Road Cam", stamp)).toBe(true);
    expect(fetched).toHaveBeenCalledWith(clip.url);
    expect(link.download).toBe("UA814EC-RoadCam-1797093004000.mp4");
    expect(link.click).toHaveBeenCalledOnce();
  });
});
