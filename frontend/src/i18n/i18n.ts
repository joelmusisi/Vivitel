/**
 * Lightweight i18n store.
 *
 * - Message keys are the English UI strings themselves, so an untranslated key renders in English.
 * - The chosen language is a browser preference (`vivi.language` in localStorage). It is picked on
 *   the login page and is never cleared on sign-out, so it carries into and across sessions.
 * - Each language loads lazily: hand-written `./locales/<code>.ts` (wins) over the full catalogue
 *   `./locales/ui/<code>.json`, which covers every screen via the DOM translator (domTranslator.ts).
 * - Only translate UI chrome. Never pass user data (asset, site, notification names) through `t`.
 */
import { applyDomTranslation } from "./domTranslator";
import { DEFAULT_LANGUAGE, languageDirection, normalizeLanguage, type LanguageCode } from "./languages";

export type Messages = Readonly<Record<string, string>>;
export type TranslateVars = Readonly<Record<string, string | number>>;
export type Translate = (key: string, vars?: TranslateVars) => string;

export const LANGUAGE_STORAGE_KEY = "vivi.language";

type I18nState = { language: LanguageCode; messages: Messages };

const EMPTY: Messages = Object.freeze({});
let state: I18nState = { language: DEFAULT_LANGUAGE, messages: EMPTY };
let requestSeq = 0;
const listeners = new Set<() => void>();

const localeLoaders = import.meta.glob<{ default: Messages }>("./locales/*.ts");
const catalogueLoaders = import.meta.glob<{ default: Messages }>("./locales/ui/*.json");

/** Look up `key` in `messages`, falling back to the English key, then fill `{name}` placeholders. */
export function translate(messages: Messages, key: string, vars?: TranslateVars): string {
  const translated = messages[key];
  const template = typeof translated === "string" && translated.trim() ? translated : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  );
}

export function readStoredLanguage(): LanguageCode {
  if (typeof window === "undefined") return DEFAULT_LANGUAGE;
  try {
    return normalizeLanguage(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)) ?? DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

function storeLanguage(code: LanguageCode) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
  } catch {
    // Storage blocked (private mode etc.): the choice still applies for this page load.
  }
}

function applyDocumentLanguage(code: LanguageCode) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.lang = code;
  root.dir = languageDirection(code);
}

export async function loadMessages(code: LanguageCode): Promise<Messages> {
  if (code === DEFAULT_LANGUAGE) return EMPTY;
  const load = async (loader: (() => Promise<{ default: Messages }>) | undefined): Promise<Messages> => {
    if (!loader) return EMPTY;
    try {
      return (await loader()).default ?? EMPTY;
    } catch (error) {
      console.warn(`[i18n] could not load "${code}" messages; showing English`, error);
      return EMPTY;
    }
  };
  const [catalogue, curated] = await Promise.all([
    load(catalogueLoaders[`./locales/ui/${code}.json`]),
    load(localeLoaders[`./locales/${code}.ts`])
  ]);
  return Object.freeze({ ...catalogue, ...curated });
}

/** Switch language. Saves the choice unless `persist` is false. Later calls win over slower earlier ones. */
export async function setLanguage(value: unknown, options?: { persist?: boolean }): Promise<LanguageCode> {
  const code = normalizeLanguage(value) ?? DEFAULT_LANGUAGE;
  if (options?.persist !== false) storeLanguage(code);
  const seq = ++requestSeq;
  const messages = await loadMessages(code);
  if (seq !== requestSeq) return state.language;
  state = { language: code, messages };
  applyDocumentLanguage(code);
  applyDomTranslation(code === DEFAULT_LANGUAGE ? null : messages);
  listeners.forEach((listener) => listener());
  return code;
}

export function getLanguage(): LanguageCode {
  return state.language;
}

export function getI18nSnapshot(): I18nState {
  return state;
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Translate with the current language, for code outside React (toasts, class components). */
export const t: Translate = (key, vars) => translate(state.messages, key, vars);

let initialized = false;

/** Apply the saved language at start-up and follow changes made in other tabs. */
export function initI18n(): Promise<LanguageCode> {
  if (!initialized && typeof window !== "undefined") {
    initialized = true;
    window.addEventListener("storage", (event) => {
      if (event.key !== LANGUAGE_STORAGE_KEY) return;
      void setLanguage(event.newValue, { persist: false });
    });
  }
  return setLanguage(readStoredLanguage(), { persist: false });
}

/** Test helper: back to English with no listeners. */
export function resetI18nForTests() {
  requestSeq += 1;
  state = { language: DEFAULT_LANGUAGE, messages: EMPTY };
  listeners.clear();
  applyDocumentLanguage(DEFAULT_LANGUAGE);
}
