import { useEffect, useState } from "react";
import { getSiteTimeZoneSettings, resolveTimeZoneForSite, SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT } from "../utils/api";

/** Time zone of the selected site. Right from the first paint, and changes only when the setting or the site does. */
export function useSiteTimeZone(): string {
  const [timeZone, setTimeZone] = useState(() => resolveTimeZoneForSite("", null));
  useEffect(() => {
    let mounted = true;
    const apply = () => {
      if (mounted) setTimeZone(resolveTimeZoneForSite("", null));
    };
    const reload = () => {
      apply();
      void getSiteTimeZoneSettings().then(apply);
    };
    reload();
    window.addEventListener(SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT, apply);
    window.addEventListener("vivi:contextchange", reload);
    return () => {
      mounted = false;
      window.removeEventListener(SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT, apply);
      window.removeEventListener("vivi:contextchange", reload);
    };
  }, []);
  return timeZone;
}
