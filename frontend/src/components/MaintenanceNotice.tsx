import { useI18n } from "../i18n/useI18n";
import { DEFAULT_MAINTENANCE_MESSAGE, useMaintenanceNotice } from "../utils/maintenanceNotice";

/** Light-blue box under the logo on the sign-in card while a software update runs. */
export function MaintenanceLoginNotice() {
  const notice = useMaintenanceNotice();
  const { t } = useI18n();
  if (!notice.active) return null;
  const message = notice.message === DEFAULT_MAINTENANCE_MESSAGE ? t(DEFAULT_MAINTENANCE_MESSAGE) : notice.message;
  return (
    <div className="maintenance-login-notice" role="status">
      {message}
    </div>
  );
}

/** Red pill in the top navigation next to the icons while a software update runs. */
export function MaintenanceHeaderPill() {
  const notice = useMaintenanceNotice();
  const { t } = useI18n();
  if (!notice.active) return null;
  return (
    <span className="maintenance-header-pill" role="status" title={notice.message}>
      {t("Software update in progress")}
    </span>
  );
}
