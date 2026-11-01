import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLanguage,
  initI18n,
  LANGUAGE_STORAGE_KEY,
  loadMessages,
  readStoredLanguage,
  resetI18nForTests,
  setLanguage,
  subscribeI18n,
  t,
  translate
} from "./i18n";
import { LANGUAGES, languageDirection, normalizeLanguage } from "./languages";
import { ALL_MESSAGE_KEYS, BRAND_STRINGS, LOGIN_STRINGS, NAV_STRINGS } from "./catalog";
import uiStrings from "./uiStrings.json";
import uiTemplates from "./uiTemplates.json";

const KNOWN_KEYS = new Set<string>([...ALL_MESSAGE_KEYS, ...uiStrings, ...uiTemplates]);

// Minimal browser globals (no jsdom in this project).
class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string) {
    return this.items.has(key) ? this.items.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  clear() {
    this.items.clear();
  }
}
const memoryStorage = new MemoryStorage();
const blockedStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  }
};
const fakeWindow = { localStorage: memoryStorage as unknown, addEventListener: () => {} };
const root = { lang: "", dir: "" };
vi.stubGlobal("window", fakeWindow);
vi.stubGlobal("document", { documentElement: root });

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("normalizeLanguage", () => {
  it("accepts supported codes and regional variants", () => {
    expect(normalizeLanguage("fr")).toBe("fr");
    expect(normalizeLanguage(" PT-br ")).toBe("pt");
    expect(normalizeLanguage("zh_CN")).toBe("zh");
  });

  it("rejects unknown or empty values", () => {
    expect(normalizeLanguage("xx")).toBeNull();
    expect(normalizeLanguage("")).toBeNull();
    expect(normalizeLanguage(null)).toBeNull();
  });

  it("offers ten languages with Arabic as the only right-to-left one", () => {
    expect(LANGUAGES).toHaveLength(10);
    expect(LANGUAGES.filter((language) => languageDirection(language.code) === "rtl").map((l) => l.code)).toEqual(["ar"]);
  });
});

describe("translate", () => {
  it("falls back to the English key when a translation is missing or blank", () => {
    expect(translate({}, "Save")).toBe("Save");
    expect(translate({ Save: "  " }, "Save")).toBe("Save");
    expect(translate({ Save: "Enregistrer" }, "Save")).toBe("Enregistrer");
  });

  it("fills placeholders and leaves unknown ones alone", () => {
    expect(translate({ "Welcome {name}": "Bienvenue {name}" }, "Welcome {name}", { name: "Ada" })).toBe("Bienvenue Ada");
    expect(translate({}, "© {year} Vivitel.", { year: 2026 })).toBe("© 2026 Vivitel.");
    expect(translate({}, "Hi {who}", {})).toBe("Hi {who}");
  });
});

describe("language store", () => {
  beforeEach(() => {
    fakeWindow.localStorage = memoryStorage;
    memoryStorage.clear();
    resetI18nForTests();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fakeWindow.localStorage = memoryStorage;
    resetI18nForTests();
  });

  it("defaults to English when nothing (or junk) is saved", () => {
    expect(readStoredLanguage()).toBe("en");
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "klingon");
    expect(readStoredLanguage()).toBe("en");
  });

  it("survives blocked storage", async () => {
    fakeWindow.localStorage = blockedStorage;
    expect(readStoredLanguage()).toBe("en");
    await expect(setLanguage("es")).resolves.toBe("es");
    expect(t("Save")).toBe("Guardar");
  });

  it("saves the choice, loads the dictionary and notifies listeners", async () => {
    const listener = vi.fn();
    subscribeI18n(listener);
    await setLanguage("fr");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("fr");
    expect(getLanguage()).toBe("fr");
    expect(t("Sign in")).toBe("Se connecter");
    expect(t("A string nobody translated")).toBe("A string nobody translated");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("switches the document to right-to-left for Arabic and back", async () => {
    await setLanguage("ar");
    expect(root).toEqual({ lang: "ar", dir: "rtl" });
    await setLanguage("en");
    expect(root).toEqual({ lang: "en", dir: "ltr" });
  });

  it("applies the saved language at start-up without rewriting it", async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, "de");
    const setItem = vi.spyOn(memoryStorage, "setItem");
    await initI18n();
    expect(getLanguage()).toBe("de");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("lets the latest choice win when switching quickly", async () => {
    const slow = setLanguage("hi");
    const fast = setLanguage("sw");
    await Promise.all([slow, fast]);
    expect(getLanguage()).toBe("sw");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("sw");
  });
});

describe("locale dictionaries", () => {
  const nonEnglish = LANGUAGES.filter((language) => language.code !== "en");
  const brand = new Set<string>(BRAND_STRINGS);
  const required = [...LOGIN_STRINGS, ...NAV_STRINGS].filter((key) => !brand.has(key));

  it.each(nonEnglish.map((language) => language.code))("%s only uses known keys and keeps placeholders", async (code) => {
    const messages = await loadMessages(code);
    const keys = Object.keys(messages);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => !KNOWN_KEYS.has(key))).toEqual([]);
    for (const key of keys) {
      expect(placeholders(messages[key]), `${code}: ${key}`).toEqual(placeholders(key));
    }
  });

  it.each(nonEnglish.map((language) => language.code))("%s translates the login page and navigation", async (code) => {
    const messages = await loadMessages(code);
    expect(required.filter((key) => !messages[key])).toEqual([]);
  });
});
