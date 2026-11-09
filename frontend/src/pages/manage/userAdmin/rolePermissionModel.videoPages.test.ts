import { describe, expect, it } from "vitest";
import { TrackNav } from "../../../navData";
import { allRolePagePaths, buildPermissionCategories } from "./rolePermissionModel";

const VIDEO_SUBPAGES = [
  "/Track/videos/video-gallery",
  "/Track/videos/live-video-streaming",
  "/Track/videos/device-remote-actions"
];

describe("video telematics menu pages", () => {
  it("are listed in the Video Telematics menu", () => {
    const group = TrackNav.find((item) => item.title === "VIDEO TELEMATICS");
    expect(group?.items.map((item) => item.path)).toEqual(["/Track/videos/dashboard", ...VIDEO_SUBPAGES]);
  });

  it("share the Dashboard permission instead of adding role rows", () => {
    const paths = allRolePagePaths(buildPermissionCategories());
    expect(paths).toContain("/Track/videos/dashboard");
    for (const path of VIDEO_SUBPAGES) expect(paths).not.toContain(path);
  });
});
