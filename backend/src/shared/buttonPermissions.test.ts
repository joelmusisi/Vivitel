import { describe, expect, it } from "vitest";
import { mergeRolePermissionRows } from "./buttonPermissions";

const page = "/Track/fleet/assets";

describe("mergeRolePermissionRows", () => {
  it("grants every button of the checked kinds for a role whose buttons were never ticked", () => {
    const rows = mergeRolePermissionRows([{ roleId: "r1", pagePath: page, view: true, edit: true, delete: false }]);
    const paths = rows.map((row) => row.pagePath).sort();
    expect(paths).toEqual([page, `${page}#@edit`, `${page}#@view`]);
  });

  it("uses only the ticked buttons once a role has configured them", () => {
    const rows = mergeRolePermissionRows([
      { roleId: "r1", pagePath: page, view: true, edit: true, delete: true },
      { roleId: "r1", pagePath: `${page}#!`, view: true, edit: false, delete: false },
      { roleId: "r1", pagePath: `${page}#delete`, view: true, edit: false, delete: false }
    ]);
    const paths = rows.map((row) => row.pagePath).sort();
    expect(paths).toEqual([page, `${page}#!`, `${page}#delete`]);
  });

  it("keeps another role's page rights when one role ticked buttons", () => {
    const rows = mergeRolePermissionRows([
      { roleId: "ticked", pagePath: page, view: true, edit: false, delete: false },
      { roleId: "ticked", pagePath: `${page}#!`, view: true, edit: false, delete: false },
      { roleId: "legacy", pagePath: page, view: true, edit: true, delete: true }
    ]);
    const paths = rows.map((row) => row.pagePath);
    expect(paths).toContain(`${page}#@delete`);
    expect(rows.find((row) => row.pagePath === page)).toMatchObject({ view: true, edit: true, delete: true });
  });
});
