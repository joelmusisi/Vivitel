import { describe, expect, it } from "vitest";
import { createLoadSlots } from "./loadSlots";

describe("createLoadSlots", () => {
  it("runs only as many as allowed and starts the next when one finishes", () => {
    const acquire = createLoadSlots(2);
    const started: number[] = [];
    const release = [1, 2, 3, 4].map((id) => acquire(() => started.push(id)));
    expect(started).toEqual([1, 2]);
    release[0]();
    expect(started).toEqual([1, 2, 3]);
    release[0](); // a second release frees nothing
    expect(started).toEqual([1, 2, 3]);
  });

  it("skips one that left the queue before its turn", () => {
    const acquire = createLoadSlots(1);
    const started: number[] = [];
    const first = acquire(() => started.push(1));
    const second = acquire(() => started.push(2));
    acquire(() => started.push(3));
    second();
    first();
    expect(started).toEqual([1, 3]);
  });
});
