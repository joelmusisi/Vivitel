/**
 * Findings that pages hand to Ada: a plain-language reason and a suggested fix.
 * In-memory only (per tab). Each scope (e.g. "fuel:<assetId>") replaces its own list.
 */
export type AdaInsight = {
  id: string;
  topic: string;
  /** Asset registration or other subject the finding is about. */
  subject: string;
  severity: "warning" | "info";
  title: string;
  reason: string;
  fix: string;
  atMs?: number;
};

const MAX_SCOPES = 20;
const store = new Map<string, AdaInsight[]>();
const listeners = new Set<() => void>();

export const publishAdaInsights = (scope: string, insights: AdaInsight[]) => {
  store.delete(scope);
  if (insights.length) {
    const atMs = Date.now();
    store.set(scope, insights.map((insight) => ({ ...insight, atMs })));
  }
  while (store.size > MAX_SCOPES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  for (const listener of listeners) listener();
};

/** Newest scope first. */
export const getAdaInsights = (): AdaInsight[] => Array.from(store.values()).reverse().flat();

export const subscribeAdaInsights = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const clearAdaInsights = () => {
  store.clear();
  for (const listener of listeners) listener();
};
