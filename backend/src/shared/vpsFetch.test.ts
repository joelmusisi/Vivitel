import { afterEach, describe, expect, it, vi } from "vitest";
import { vpsFetch } from "./vpsFetch";

const hang = (_url: unknown, init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));

afterEach(() => vi.unstubAllGlobals());

describe("vpsFetch", () => {
  it("gives up on a server that never answers", async () => {
    vi.stubGlobal("fetch", vi.fn(hang));
    await expect(vpsFetch("https://vps.test/a", {}, { timeoutMs: 20 })).rejects.toThrow("did not answer");
  });
  it("asks once more for a read, and returns the second answer", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("", { status: 502 })).mockResolvedValueOnce(new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await (await vpsFetch("https://vps.test/a", {}, { retryRead: true })).text()).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("never repeats a write", async () => {
    const fetchMock = vi.fn(hang);
    vi.stubGlobal("fetch", fetchMock);
    await expect(vpsFetch("https://vps.test/a", { method: "POST" }, { timeoutMs: 20, retryRead: true })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
