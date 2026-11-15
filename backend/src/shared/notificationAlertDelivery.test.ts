import { describe, expect, it } from "vitest";
import {
  buildTraccarNotificatorsFromPayload,
  resolveUserAlertDeliveryFromParameters,
  resolveUserAlertDeliveryFromPayload,
  TRACCAR_USER_ALERT_NOTIFICATORS
} from "./notificationAlertDelivery";

describe("notificationAlertDelivery (backend)", () => {
  it("gives Traccar a named channel, because an empty one drops devices at login", () => {
    expect(TRACCAR_USER_ALERT_NOTIFICATORS).toBe("web");
    expect(
      buildTraccarNotificatorsFromPayload({
        parameters: {
          active: { enabled: true, userAlerts: { email: true, inApp: true, sms: true } }
        }
      })
    ).toBe(TRACCAR_USER_ALERT_NOTIFICATORS);
  });

  it("never delivers when active message is not enabled", () => {
    expect(
      resolveUserAlertDeliveryFromParameters({
        active: { enabled: false, userAlerts: { email: true, inApp: true, sms: true } },
        record: { recordingType: "Notification", userAlerts: { email: true, inApp: true, sms: true } }
      })
    ).toBeNull();
  });

  it("location alerts are independent of the active message setting", () => {
    expect(
      resolveUserAlertDeliveryFromParameters(
        { record: { recordingType: "Notification", userAlerts: { email: true, inApp: true, sms: false } } },
        { locationAlert: true }
      )
    ).toEqual({ email: true, inApp: true, sms: false });
  });

  it("resolves library rows saved from Location Alerts (no recordingType)", () => {
    const parameters = { record: { event: true, userAlerts: { email: true, inApp: false, sms: false } } };
    expect(resolveUserAlertDeliveryFromParameters(parameters, { locationAlert: true })).toEqual({
      email: true,
      inApp: false,
      sms: false
    });
    // Not a location alert: still needs "Send active message".
    expect(resolveUserAlertDeliveryFromParameters(parameters)).toBeNull();
  });

  it("resolves location alerts that keep channels at the top of viviConfig", () => {
    const viviConfig = JSON.stringify({
      userAlerts: { email: true, inApp: false, sms: false },
      parameters: { selectedLocations: ["Gate"] }
    });
    expect(resolveUserAlertDeliveryFromPayload({ viviConfig }, { locationAlert: true })).toEqual({
      email: true,
      inApp: false,
      sms: false
    });
    expect(resolveUserAlertDeliveryFromPayload({ viviConfig })).toBeNull();
  });

  it("resolves active message delivery", () => {
    expect(
      resolveUserAlertDeliveryFromParameters({
        active: { enabled: true, userAlerts: { email: true, inApp: true, sms: false } }
      })
    ).toEqual({ email: true, inApp: true, sms: false });
  });
});
