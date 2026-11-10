import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { APP_VERSION } from "../appVersion";
import {
  PAGE_REFRESH_COOLDOWN_MS,
  formatSinceRefresh,
  markPageDataLoaded,
  requestPageRefresh,
  setPageStatusRightSlot,
  usePageRefreshState
} from "../utils/pageRefresh";

function RefreshIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M20 11a8 8 0 0 0-14.9-4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M4 4v4h4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 13a8 8 0 0 0 14.9 4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M20 20v-4h-4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Bottom of every signed-in page: "v2.56.20 · Last refresh: less than 30 seconds ago ⟳ Refresh".
 * Refresh reloads the open page's data only, and rests for 30 seconds after each use.
 */
export default function PageStatusBar() {
  const location = useLocation();
  const { refreshable, lastRefreshAt } = usePageRefreshState();
  const [now, setNow] = useState(() => Date.now());

  // Opening a page loads its data, so the clock starts there.
  useEffect(() => {
    markPageDataLoaded();
  }, [location.pathname]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const waitMs = Math.max(0, PAGE_REFRESH_COOLDOWN_MS - (now - lastRefreshAt));
  const ready = waitMs === 0;
  const showRefresh = refreshable > 0;

  return (
    <div className="page-status-bar" role="status" aria-live="off">
      <div className="page-status-left">
      <span className="page-status-version" aria-label={`Version ${APP_VERSION}`}>
        v{APP_VERSION}
      </span>
      {showRefresh ? (
        <>
          <span className="page-status-sep" aria-hidden="true">
            ·
          </span>
          <span className="page-status-last">
            <strong>Last refresh:</strong> {formatSinceRefresh(lastRefreshAt, now)}
          </span>
          <button
            type="button"
            className={`page-status-refresh${ready ? " ready" : ""}`}
            disabled={!ready}
            title={ready ? "Reload this page's data" : `Available in ${Math.ceil(waitMs / 1000)} s`}
            onClick={() => {
              if (requestPageRefresh()) setNow(Date.now());
            }}
          >
            <RefreshIcon />
            Refresh
          </button>
        </>
      ) : null}
      </div>
      <span className="page-status-copyright">Copyright Reserved © 2025 Vivi Telematics.</span>
      {/* Pages with page numbers render them here (FooterPager). */}
      <div className="page-status-right" ref={setPageStatusRightSlot} />
    </div>
  );
}
