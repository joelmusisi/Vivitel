import { describe, expect, it } from "vitest";
import { canAccessAction } from "./actionAccess";

const page = "/Track/fleet/assets";
const base = { pagePath: page, principalKind: "user", mode: "deny-by-default" as const, loaded: true };
const row = (pagePath: string, view = true, edit = false, del = false) => ({ pagePath, view, edit, delete: del });

describe("canAccessAction", () => {
  it("allows a button ticked on the role even without page delete", () => {
    const rows = [row(page), row(`${page}#!`), row(`${page}#delete`)];
    expect(canAccessAction({ ...base, actionKey: "delete", rows })).toBe(true);
  });

  it("denies a button left unticked once the role's buttons were chosen", () => {
    const rows = [row(page, true, true, true), row(`${page}#!`), row(`${page}#edit`)];
    expect(canAccessAction({ ...base, actionKey: "delete", rows })).toBe(false);
    expect(canAccessAction({ ...base, actionKey: "edit", rows })).toBe(true);
  });

  it("uses inherited grants for roles saved before button rights", () => {
    const rows = [row(page, true, true, false), row(`${page}#@view`), row(`${page}#@edit`)];
    expect(canAccessAction({ ...base, actionKey: "edit", rows })).toBe(true);
    expect(canAccessAction({ ...base, actionKey: "delete", rows })).toBe(false);
  });

  it("falls back to page rights when the server sends no button rows", () => {
    const rows = [row(page, true, false, true)];
    expect(canAccessAction({ ...base, actionKey: "delete", rows })).toBe(true);
    expect(canAccessAction({ ...base, actionKey: "edit", rows })).toBe(false);
  });

  it("never lets inherited rights grant an explicit-only button", () => {
    const live = "/Track/tracking/live";
    const rows = [row(live, true, true, true), row(`${live}#@view`)];
    expect(canAccessAction({ ...base, pagePath: live, actionKey: "device health", rows })).toBe(false);
    expect(canAccessAction({ ...base, pagePath: live, actionKey: "device health", rows: [...rows, row(`${live}#device health`)] })).toBe(true);
  });

  it("does not restrict the platform admin", () => {
    expect(canAccessAction({ ...base, principalKind: "admin", actionKey: "delete", rows: [] })).toBe(true);
  });
});
