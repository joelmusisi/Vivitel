import { beforeEach, describe, expect, it, vi } from "vitest";

let principal: Record<string, unknown> | null = { userId: "boss" };
vi.mock("../../../utils/api", () => ({ getCachedPrincipal: () => (principal ? { principal } : null) }));
import { cachedUser, readUserList, saveUserList } from "./userListCache";

const list = { users: [{ id: "u1", name: "Amina", email: "a@example.test" }] as any[], groups: [], groupUsers: [] };

describe("the last Users list", () => {
  beforeEach(() => {
    principal = { userId: "boss" };
  });

  it("shows the last list of a database and the user in it", () => {
    saveUserList("d:o:db1", list);
    expect(readUserList("d:o:db1")?.users).toHaveLength(1);
    expect(cachedUser("d:o:db1", "u1")?.name).toBe("Amina");
    expect(readUserList("d:o:db2")).toBeNull();
  });

  it("is never shown to someone else signed in on the same tab", () => {
    saveUserList("d:o:db1", list);
    principal = { userId: "other" };
    expect(readUserList("d:o:db1")).toBeNull();
    principal = null;
    expect(readUserList("d:o:db1")).toBeNull();
  });
});
