import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Page data refresh, driven by the footer's Refresh button.
 *
 * Refresh reloads only the open page's data (each page reloads with its own loader); the app and the
 * page itself stay as they are, so filters, selections and unsaved edits are kept. A page opts in by
 * listening with onPageRefresh() / usePageRefresh(); the footer shows the button only while at least
 * one listener is registered.
 */

export const PAGE_REFRESH_EVENT = "vivi:page-data-refresh";
/** The button rests this long after each refresh (and after a page opens). */
export const PAGE_REFRESH_COOLDOWN_MS = 30_000;

type State = { refreshable: number; lastRefreshAt: number };
let state: State = { refreshable: 0, lastRefreshAt: Date.now() };
const subscribers = new Set<() => void>();

function setState(next: Partial<State>) {
  state = { ...state, ...next };
  for (const notify of subscribers) notify();
}

export function subscribePageRefresh(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

export function getPageRefreshState(): State {
  return state;
}

export function usePageRefreshState(): State {
  return useSyncExternalStore(subscribePageRefresh, getPageRefreshState, getPageRefreshState);
}

/** A page's data was (re)loaded: restart the "Last refresh" clock and the 30-second rest. */
export function markPageDataLoaded(at = Date.now()) {
  setState({ lastRefreshAt: at });
}

/** Ask the open page to reload its data. Ignored while the button is resting. */
export function requestPageRefresh(now = Date.now()) {
  if (now - state.lastRefreshAt < PAGE_REFRESH_COOLDOWN_MS) return false;
  markPageDataLoaded(now);
  window.dispatchEvent(new CustomEvent(PAGE_REFRESH_EVENT));
  return true;
}

/** Listen for Refresh outside React state (e.g. inside a page's own load effect). Returns the cleanup. */
export function onPageRefresh(handler: () => void): () => void {
  const listener = () => handler();
  window.addEventListener(PAGE_REFRESH_EVENT, listener);
  setState({ refreshable: state.refreshable + 1 });
  return () => {
    window.removeEventListener(PAGE_REFRESH_EVENT, listener);
    setState({ refreshable: Math.max(0, state.refreshable - 1) });
  };
}

/** React hook form of onPageRefresh; always calls the latest handler. */
export function usePageRefresh(handler: () => void | Promise<unknown>, enabled = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return onPageRefresh(() => {
      void ref.current();
    });
  }, [enabled]);
}

/* Right-hand slot of the status bar, where pages put their page numbers. */
let rightSlot: HTMLElement | null = null;
const slotSubscribers = new Set<() => void>();
export function setPageStatusRightSlot(el: HTMLElement | null) {
  if (rightSlot === el) return;
  rightSlot = el;
  for (const notify of slotSubscribers) notify();
}
export function usePageStatusRightSlot(): HTMLElement | null {
  return useSyncExternalStore(
    (notify) => {
      slotSubscribers.add(notify);
      return () => {
        slotSubscribers.delete(notify);
      };
    },
    () => rightSlot,
    () => null
  );
}

/** "less than 30 seconds ago", "1 minute ago", "12 minutes ago", "2 hours ago". */
export function formatSinceRefresh(lastRefreshAt: number, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - lastRefreshAt) / 1000));
  if (seconds < 30) return "less than 30 seconds ago";
  if (seconds < 60) return "less than a minute ago";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
}
