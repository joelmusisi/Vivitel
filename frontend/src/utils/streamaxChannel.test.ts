import { describe, expect, it } from "vitest";
import { liveChannelFor } from "./streamaxChannel";

describe("live video channel", () => {
  it("opens the view a Streamax button is named after", () => {
    const views = ["Forward", "DMS", "In cab", "External L", "External R"];
    expect(views.map((label, index) => liveChannelFor(true, index + 1, label))).toEqual([1, 3, 2, 4, 5]);
  });

  it("does not depend on the order or the spelling of the views", () => {
    const views = ["Road Cam", "Incab", "DMS"];
    expect(views.map((label, index) => liveChannelFor(true, index + 1, label))).toEqual([1, 2, 3]);
  });

  it("leaves every other camera on the button's own position", () => {
    expect(["Forward", "DMS", "In cab"].map((label, index) => liveChannelFor(false, index + 1, label))).toEqual([1, 2, 3]);
  });
});
