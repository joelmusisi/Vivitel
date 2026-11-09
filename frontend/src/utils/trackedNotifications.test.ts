import { describe, expect, it } from "vitest";
import { notificationDisplayName } from "./notificationDisplayName";
import { mergeTrackedTokens, notificationToken, trackedNotificationMatcher } from "./trackedNotifications";

describe("notificationDisplayName", () => {
  it("labels video notifications VIVI Vision", () => {
    expect(notificationDisplayName("Ai: Driver distraction")).toBe("VIVI Vision: Driver distraction");
    expect(notificationDisplayName("AI: Driver fatigue")).toBe("VIVI Vision: Driver fatigue");
    expect(notificationDisplayName("DVR Error detected")).toBe("VIVI Vision: DVR Error detected");
    expect(notificationDisplayName("808 Panic")).toBe("VIVI Vision: Panic");
    expect(notificationDisplayName("Video loss")).toBe("VIVI Vision: Video loss");
  });

  it("leaves other notifications alone", () => {
    expect(notificationDisplayName("Ignition on")).toBe("Ignition on");
    expect(notificationDisplayName("Vivi Rovi Mini: Low Oil Level Error")).toBe("Vivi Rovi Mini: Low Oil Level Error");
  });

  it("does not double up", () => {
    const once = notificationDisplayName("Ai: Lens covered");
    expect(notificationDisplayName(once)).toBe(once);
  });
});

describe("mergeTrackedTokens", () => {
  it("replaces only what the page lists", () => {
    expect(mergeTrackedTokens(["a", "b", "elsewhere"], ["a", "b", "c"], ["c"])).toEqual(["elsewhere", "c"]);
  });

  it("removes a page's picks when it clears them", () => {
    expect(mergeTrackedTokens(["a"], ["a"], [])).toEqual([]);
  });
});

describe("trackedNotificationMatcher", () => {
  const matcher = (...names: string[]) => trackedNotificationMatcher(new Set(names.map(notificationToken)));

  it("shows everything when nothing is tracked", () => {
    expect(matcher()("Anything")).toBe(true);
  });

  it("matches the same notification written differently", () => {
    expect(matcher("Ai: Driver fatigue - yawning")("ai: driver fatigue yawning")).toBe(true);
  });

  it("hides what is not tracked", () => {
    expect(matcher("Ignition on")("Ai: Lens covered")).toBe(false);
  });

  it("matches a standalone camera's CMSV6 name to its library notification", () => {
    expect(matcher("Ai: Driver fatigue - eye closing")("AI: Driver fatigue")).toBe(true);
    expect(matcher("Ai: Lane departure warning")("AI: Driver fatigue")).toBe(false);
  });

  it("keeps library notifications distinct from each other", () => {
    expect(matcher("Ai: Driver fatigue - eye closing")("Ai: Driver fatigue - yawning")).toBe(false);
  });
});
