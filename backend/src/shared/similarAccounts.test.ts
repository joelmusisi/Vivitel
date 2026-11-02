import { describe, expect, it } from "vitest";
import { findSimilarAccounts } from "./similarAccounts";

const users = [
  { id: "ca", email: "emily.jiang@eskywireless.ca" },
  { id: "com", email: "Emily.Jiang@eskywireless.com" },
  { id: "other", email: "emily@eskywireless.com" }
];

describe("similar accounts", () => {
  it("finds the same mailbox name on another domain", () => {
    expect(findSimilarAccounts(users, "emily.jiang@eskywireless.ca", "ca").map((u) => u.id)).toEqual(["com"]);
    expect(findSimilarAccounts(users, "EMILY.JIANG@eskywireless.com", "com").map((u) => u.id)).toEqual(["ca"]);
  });

  it("ignores the account itself, exact duplicates and different mailbox names", () => {
    expect(findSimilarAccounts(users, "emily.jiang@eskywireless.ca")).toEqual([users[1]]);
    expect(findSimilarAccounts(users, "nobody@eskywireless.ca")).toEqual([]);
    expect(findSimilarAccounts(users, "not-an-email")).toEqual([]);
  });
});
