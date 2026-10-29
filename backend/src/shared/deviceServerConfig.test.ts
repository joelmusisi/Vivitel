import { describe, expect, it } from "vitest";
import { READ_SERVER_IP_ACTION_PATH, buildServerConfigCommand } from "./deviceServerConfig";

describe("device server config readback", () => {
  it("builds the readback command per protocol", () => {
    expect(buildServerConfigCommand("teltonika")).toBe("getparam 2004;2005");
    expect(buildServerConfigCommand("GT06")).toBe("SERVER#");
    expect(buildServerConfigCommand("h02")).toBeNull();
    expect(buildServerConfigCommand(undefined)).toBeNull();
  });

  it("uses the page button permission path", () => {
    expect(READ_SERVER_IP_ACTION_PATH).toBe("/Control/config/Vivi-d-Track-configuration#read server ip");
  });
});
