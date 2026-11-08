import { describe, expect, it } from "vitest";
import {
  DEMO_EXPIRED_MESSAGE,
  DEMO_TRIAL_MS,
  activateDemoRecord,
  advanceDemoOnLogin,
  buildDemoOnboardingMessages,
  claimDemoNotifications,
  clearDemoAccessCache,
  createPendingDemoRecord,
  demoBlocksAccess,
  demoSharedHierarchyNeedsRevoke,
  demoSharedHierarchyVisible,
  markDemoSharedHierarchyRevoked,
  parseDemoRecord,
  startDemoTrial,
  mergeActiveDemoPermissions,
  parseSupportNotifyEmails,
  toPublicDemoStatus
} from "./demoAccess";

const START = Date.parse("2026-10-03T12:00:00.000Z");

describe("demo access", () => {
  it("keeps support addresses out of the public status", () => {
    clearDemoAccessCache();
    const record = advanceDemoOnLogin(
      createPendingDemoRecord({
        userId: "user-1",
        email: "client@example.com",
        name: "Ada",
        nowIso: new Date(START).toISOString()
      }),
      START
    ).record;
    const status = toPublicDemoStatus(record, START + 1000);
    expect(status).toMatchObject({
      active: true,
      expired: false,
      daysRemaining: 14,
      showTour: true
    });
    expect(JSON.stringify(status)).not.toContain("@");
    expect(JSON.stringify(status)).not.toContain("client@example.com");
  });

  it("starts one continuous 14-day window and then blocks", () => {
    const pending = createPendingDemoRecord({
      userId: "user-1",
      email: "client@example.com",
      name: "Ada",
      nowIso: new Date(START).toISOString()
    });
    expect(demoBlocksAccess(pending, START)).toBe(false);
    const first = advanceDemoOnLogin(pending, START);
    expect(first.changed).toBe(true);
    expect(first.blocked).toBe(false);
    expect(Date.parse(first.record!.expiresAt!) - Date.parse(first.record!.startedAt!)).toBe(DEMO_TRIAL_MS);

    const second = advanceDemoOnLogin(first.record, START + 3 * 24 * 60 * 60 * 1000);
    expect(second.changed).toBe(false);
    expect(second.record?.startedAt).toBe(first.record?.startedAt);

    const expired = advanceDemoOnLogin(first.record, START + DEMO_TRIAL_MS);
    expect(expired.blocked).toBe(true);
    expect(expired.blockMessage).toBe(DEMO_EXPIRED_MESSAGE);
    expect(toPublicDemoStatus(first.record, START + DEMO_TRIAL_MS)?.active).toBe(false);

    const activated = activateDemoRecord(first.record!, new Date(START + DEMO_TRIAL_MS).toISOString());
    expect(advanceDemoOnLogin(activated, START + DEMO_TRIAL_MS + 1000).blocked).toBe(false);
    expect(toPublicDemoStatus(activated, START + DEMO_TRIAL_MS + 1000)).toMatchObject({
      active: true,
      expired: false,
      activated: true,
      showTour: false
    });
  });

  it("removes the shared demo site as soon as the account is activated", () => {
    const pending = createPendingDemoRecord({
      userId: "user-1",
      email: "client@example.com",
      name: "Sten",
      nowIso: new Date(START).toISOString(),
      organisationName: "Sten Org",
      dealerName: "Sten Dealer",
      databaseName: "Sten DB",
      siteName: "Sten",
      personalTenantId: "sten-org:sten-dealer:sten-db"
    });
    expect(demoSharedHierarchyVisible(pending, START)).toBe(true);
    const started = advanceDemoOnLogin(pending, START).record!;
    expect(demoSharedHierarchyVisible(started, START + 3 * 24 * 60 * 60 * 1000)).toBe(true);
    expect(demoSharedHierarchyNeedsRevoke(started, START + 3 * 24 * 60 * 60 * 1000)).toBe(false);
    const activated = activateDemoRecord(started, new Date(START + 2 * 24 * 60 * 60 * 1000).toISOString());
    expect(demoSharedHierarchyVisible(activated, START + 2 * 24 * 60 * 60 * 1000 + 1)).toBe(false);
    expect(demoSharedHierarchyNeedsRevoke(activated, START + 2 * 24 * 60 * 60 * 1000 + 1)).toBe(true);
    // Revoked once. A support user can add the Demo site back and it is not taken away again.
    const revoked = markDemoSharedHierarchyRevoked(activated, new Date(START + 2 * 24 * 60 * 60 * 1000 + 1).toISOString());
    expect(demoSharedHierarchyNeedsRevoke(revoked, START + DEMO_TRIAL_MS * 3)).toBe(false);
    expect(parseDemoRecord(JSON.stringify(revoked), "user-1")?.sharedDemoRevokedAt).toBe(revoked.sharedDemoRevokedAt);
    expect(advanceDemoOnLogin(activated, START + DEMO_TRIAL_MS + 1000).blocked).toBe(false);
  });

  it("starts the 14 days at signup, so an account that never signs in still expires", () => {
    const signup = startDemoTrial(
      createPendingDemoRecord({
        userId: "user-2",
        email: "late@example.com",
        name: "Late",
        nowIso: new Date(START).toISOString(),
        organisationName: "Org",
        dealerName: "Dealer",
        databaseName: "DB",
        siteName: "Site",
        personalTenantId: "org:dealer:db"
      }),
      START
    );
    expect(signup.startedAt).toBe(new Date(START).toISOString());
    expect(Date.parse(signup.expiresAt!) - START).toBe(DEMO_TRIAL_MS);
    // Notice counts down from signup and stays until the last day.
    expect(toPublicDemoStatus(signup, START + 1000)).toMatchObject({ active: true, expired: false, daysRemaining: 14 });
    expect(toPublicDemoStatus(signup, START + 10 * 24 * 60 * 60 * 1000)).toMatchObject({ daysRemaining: 4 });
    expect(toPublicDemoStatus(signup, START + DEMO_TRIAL_MS - 1000)).toMatchObject({ active: true, daysRemaining: 1 });
    // First sign-in on day 20: blocked, not a fresh 14 days.
    const late = advanceDemoOnLogin(signup, START + 20 * 24 * 60 * 60 * 1000);
    expect(late.blocked).toBe(true);
    expect(demoBlocksAccess(signup, START + DEMO_TRIAL_MS)).toBe(true);
    expect(demoSharedHierarchyVisible(signup, START + DEMO_TRIAL_MS)).toBe(false);
    expect(demoSharedHierarchyNeedsRevoke(signup, START + DEMO_TRIAL_MS)).toBe(true);
    expect(toPublicDemoStatus(signup, START + DEMO_TRIAL_MS)).toMatchObject({ active: false, expired: true, daysRemaining: 0 });
  });

  it("expires older records that were created but never started", () => {
    const pending = createPendingDemoRecord({
      userId: "user-3",
      email: "old@example.com",
      name: "Old",
      nowIso: new Date(START).toISOString()
    });
    expect(pending.startedAt).toBeNull();
    expect(demoBlocksAccess(pending, START + DEMO_TRIAL_MS + 1)).toBe(true);
    expect(advanceDemoOnLogin(pending, START + DEMO_TRIAL_MS + 1).blocked).toBe(true);
    const startedLate = advanceDemoOnLogin(pending, START + 5 * 24 * 60 * 60 * 1000).record!;
    expect(startedLate.startedAt).toBe(new Date(START).toISOString());
    expect(toPublicDemoStatus(pending, START + 5 * 24 * 60 * 60 * 1000)?.daysRemaining).toBe(9);
  });

  it("claims onboarding mail once and skips support when it is not configured", () => {
    const started = advanceDemoOnLogin(
      createPendingDemoRecord({
        userId: "user-1",
        email: "client@example.com",
        name: "Ada",
        nowIso: new Date(START).toISOString()
      }),
      START
    ).record!;
    const first = claimDemoNotifications(started, START, { supportConfigured: true });
    expect(first.sendClient).toBe(true);
    expect(first.sendSupport).toBe(true);
    const again = claimDemoNotifications(first.record, START + 30_000, { supportConfigured: true });
    expect(again.sendClient).toBe(false);
    expect(again.sendSupport).toBe(false);

    const withoutSupport = claimDemoNotifications(started, START, { supportConfigured: false });
    expect(withoutSupport.sendClient).toBe(true);
    expect(withoutSupport.sendSupport).toBe(false);
    expect(withoutSupport.record.supportNotifyClaimAt).toBeNull();
  });

  it("parses at most four support inboxes and ignores junk", () => {
    expect(
      parseSupportNotifyEmails(" A@Vivitel.com, a@vivitel.com; bad not-an-email b@vivitel.com c@vivitel.com d@vivitel.com e@vivitel.com ")
    ).toEqual(["a@vivitel.com", "b@vivitel.com", "c@vivitel.com", "d@vivitel.com"]);
  });

  it("adds setup pages only while the demo is active", () => {
    const pending = createPendingDemoRecord({
      userId: "user-1",
      email: "client@example.com",
      name: "Ada",
      nowIso: new Date(START).toISOString()
    });
    const started = advanceDemoOnLogin(pending, START).record!;
    const rows = [{ pagePath: "/Track/fleet/assets", view: true, edit: false, delete: false }];
    const active = mergeActiveDemoPermissions(rows, started, START + 1000);
    expect(active).toEqual(
      expect.arrayContaining([
        { pagePath: "/Track/fleet/assets", view: true, edit: true, delete: false },
        { pagePath: "/Control/config/configuration-groups", view: true, edit: true, delete: false }
      ])
    );
    expect(mergeActiveDemoPermissions(rows, started, START + DEMO_TRIAL_MS)).toEqual(rows);
    expect(mergeActiveDemoPermissions(rows, null, START)).toEqual(rows);
  });

  it("does not put support inboxes in the onboarding copy builder output keys", () => {
    const messages = buildDemoOnboardingMessages({
      name: "Ada",
      email: "client@example.com",
      startedAt: new Date(START).toISOString(),
      expiresAt: new Date(START + DEMO_TRIAL_MS).toISOString(),
      signInUrl: "https://us.vivitelematics.ca/login"
    });
    expect(messages.client.subject).toContain("demo is active");
    expect(messages.client.text).toContain("configuration group");
    expect(messages.support.text).toContain("client@example.com");
    expect(messages.client.text).not.toContain("support@");
  });
});
