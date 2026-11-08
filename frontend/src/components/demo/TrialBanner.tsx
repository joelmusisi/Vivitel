import { useEffect, useState } from "react";
import { readDemoSession, type DemoSessionStatus } from "../../utils/api";
import { showToast } from "../../utils/toast";
import "./TrialBanner.css";

const COMPACT_KEY = "vivi.demo.banner.compact";
const DAY_MS = 24 * 60 * 60 * 1000;
const TOTAL_DAYS = 14;

/** Days left from the server's end date, so the count stays right in a tab left open for days. */
function daysLeft(demo: DemoSessionStatus, nowMs: number) {
  const expires = Date.parse(String(demo.expiresAt ?? ""));
  if (!Number.isFinite(expires)) return Math.max(0, Math.min(TOTAL_DAYS, demo.daysRemaining));
  if (expires <= nowMs) return 0;
  return Math.max(1, Math.min(TOTAL_DAYS, Math.ceil((expires - nowMs) / DAY_MS)));
}

/**
 * The trial notice stays on screen for the whole 14 days, until Own Support or an admin
 * activates the account. It can be shrunk to a pill but not closed.
 */
export function TrialBanner() {
  const [demo, setDemo] = useState<DemoSessionStatus | null>(() => readDemoSession());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [compact, setCompact] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(COMPACT_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const sync = () => setDemo(readDemoSession());
    window.addEventListener("vivi:authchange", sync);
    const timer = window.setInterval(() => setNowMs(Date.now()), 60 * 1000);
    return () => {
      window.removeEventListener("vivi:authchange", sync);
      window.clearInterval(timer);
    };
  }, []);

  if (!demo || demo.activated) return null;

  const left = daysLeft(demo, nowMs);
  // Day 14 passed: the server refuses this session on the next request and suspends the account.
  if (demo.expired || left <= 0) return null;

  const setCompactMode = (next: boolean) => {
    try {
      window.localStorage.setItem(COMPACT_KEY, next ? "1" : "0");
    } catch {
      // ignore
    }
    setCompact(next);
  };

  const label = `Trial ending in ${left} day${left === 1 ? "" : "s"}`;

  if (compact) {
    return (
      <button
        type="button"
        className="trial-banner trial-banner--compact"
        role="status"
        aria-label={`${label}. Show trial details`}
        onClick={() => setCompactMode(false)}
      >
        <span className="trial-banner__dot" aria-hidden="true" />
        <strong>
          {left} day{left === 1 ? "" : "s"} left
        </strong>
      </button>
    );
  }

  const width = `${Math.max(8, (left / TOTAL_DAYS) * 100)}%`;

  return (
    <div className="trial-banner" role="status">
      <div className="trial-banner__mark" aria-hidden="true">
        <span />
      </div>
      <div className="trial-banner__copy">
        <p>Trial settings</p>
        <div className="trial-banner__meter" aria-hidden="true">
          <i style={{ width }} />
        </div>
        <strong>{label}</strong>
      </div>
      <button
        type="button"
        className="trial-banner__activate"
        onClick={() =>
          showToast("Own Support or an admin activates this account from User admin.", "info")
        }
      >
        Activate account
      </button>
      <button
        type="button"
        className="trial-banner__close"
        aria-label="Shrink trial countdown"
        title="Shrink"
        onClick={() => setCompactMode(true)}
      >
        –
      </button>
    </div>
  );
}
