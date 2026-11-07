import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ callCmsv6: vi.fn() }));

import { cmsv6CompanyOptions } from "./cmsv6Company";

describe("cmsv6CompanyOptions", () => {
  it("lists parents before their children, indented, and keeps orphans at the top level", () => {
    const options = cmsv6CompanyOptions([
      { id: 11, name: "Batch 2026-01", parentId: 1 },
      { id: 1, name: "0Myriver", parentId: 0 },
      { id: 100, name: "VIVI", parentId: 1 },
      { id: 104, name: "Riham Demo", parentId: 100 },
      { id: 7, name: "Sub-account top", parentId: 999 }
    ]);
    expect(options.map((row) => row.id)).toEqual([1, 11, 100, 104, 7]);
    expect(options[3].label).toBe("  Riham Demo · #104");
  });
});
