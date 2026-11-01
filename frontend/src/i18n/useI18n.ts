import { useCallback, useSyncExternalStore } from "react";
import { getI18nSnapshot, setLanguage, subscribeI18n, translate, type Translate } from "./i18n";

/** Current language plus a `t` bound to it; components re-render when the language changes. */
export function useI18n() {
  const snapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  const t = useCallback<Translate>((key, vars) => translate(snapshot.messages, key, vars), [snapshot]);
  return { language: snapshot.language, t, setLanguage };
}
