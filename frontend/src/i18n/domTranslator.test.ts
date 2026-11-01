import { describe, expect, it } from "vitest";
import { compileTemplates, lookupText } from "./domTranslator";
import { LANGUAGES } from "./languages";
import uiStrings from "./uiStrings.json";
import uiTemplates from "./uiTemplates.json";

const dict = {
  Save: "Enregistrer",
  Database: "Base de données",
  "Asset Type": "Type d'actif",
  "Updated {0}s ago": "Mis à jour il y a {0} s",
  "{0} on {1}? This cannot be undone.": "{0} sur {1} ? Action irréversible.",
  "{0} days left": "{0} jours restants"
};

describe("lookupText", () => {
  it("translates exact matches and keeps surrounding whitespace", () => {
    expect(lookupText(dict, "Save")).toBe("Enregistrer");
    expect(lookupText(dict, "  Asset   Type ")).toBe("  Type d'actif ");
  });

  it("handles a trailing colon or required-field star", () => {
    expect(lookupText(dict, "Database:")).toBe("Base de données:");
    expect(lookupText(dict, "Database *")).toBe("Base de données *");
    expect(lookupText(dict, "* Database")).toBe("* Base de données");
  });

  it("fills templates with the live values, in the translated order", () => {
    expect(lookupText(dict, "Updated 12s ago")).toBe("Mis à jour il y a 12 s");
    expect(lookupText(dict, "Delete on UA 814EC? This cannot be undone.")).toBe("Delete sur UA 814EC ? Action irréversible.");
    expect(lookupText(dict, "3 days left")).toBe("3 jours restants");
  });

  it("drops English plural suffixes glued to a word", () => {
    const plural = { "{0} selected trip{1}": "{0} trajet(s) sélectionné(s){1}" };
    expect(lookupText(plural, "3 selected trips")).toBe("3 trajet(s) sélectionné(s)");
    expect(lookupText(plural, "1 selected trip")).toBe("1 trajet(s) sélectionné(s)");
  });

  it("leaves user data and unknown text alone", () => {
    expect(lookupText(dict, "SHACKMAN UA 814EC")).toBeNull();
    expect(lookupText(dict, "350612078052964")).toBeNull();
    expect(lookupText(dict, "Saved")).toBeNull();
    expect(lookupText(dict, "")).toBeNull();
  });

  it("skips templates whose only literal text is too short to anchor safely", () => {
    expect(compileTemplates({ "{0}: {1}": "{0} : {1}" })).toEqual([]);
  });
});

/** Full-catalogue dictionaries generated for every screen (src/i18n/locales/ui/<code>.json). */
const catalogues = import.meta.glob<{ default: Record<string, string> }>("./locales/ui/*.json", { eager: true });
const slots = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort();

describe("full UI catalogues", () => {
  const codes = LANGUAGES.map((language) => language.code).filter((code) => code !== "en");

  it.each(codes)("%s translates every screen string and template", (code) => {
    const catalogue = catalogues[`./locales/ui/${code}.json`]?.default;
    expect(catalogue, `missing locales/ui/${code}.json`).toBeTruthy();
    const keys = [...uiStrings, ...uiTemplates];
    expect(keys.filter((key) => !String(catalogue[key] ?? "").trim())).toEqual([]);
    for (const template of uiTemplates) {
      expect(slots(catalogue[template]), `${code}: ${template}`).toEqual(slots(template));
    }
  });
});
