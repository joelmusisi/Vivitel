/**
 * Whole-page translator.
 *
 * Most screens render plain English JSX, so instead of wrapping every string in `t()` we watch the
 * DOM and swap any text node or visible attribute whose (trimmed) text is a known UI string for the
 * current language. React keeps rendering English; when it changes a node we translate it again.
 *
 * - Only exact catalogue matches are replaced, so user data (asset, site, driver, notification
 *   names) passes through untouched unless it is literally the same as a UI label.
 * - Mark anything that must never be translated with `translate="no"`, `.notranslate` or
 *   `data-no-translate`.
 * - Switching back to English restores every original string.
 */
import type { Messages } from "./i18n";

const ATTRIBUTES = ["placeholder", "title", "aria-label", "alt"] as const;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE", "svg", "SVG"]);
const OPT_OUT_SELECTOR = '[translate="no"], .notranslate, [data-no-translate], [contenteditable="true"]';

type Record_ = { original: string; translated: string };

let messages: Messages | null = null;
let observer: MutationObserver | null = null;
const textRecords = new WeakMap<Text, Record_>();
const attrRecords = new WeakMap<Element, Map<string, Record_>>();
/** Every node we changed, so English can be restored (WeakMaps cannot be iterated). */
let touchedTexts = new Set<WeakRef<Text>>();
let touchedElements = new Set<WeakRef<Element>>();

const SUFFIXES = [":", " *", "*", "…", "...", " →", "?"];

type Template = { anchor: string; pattern: RegExp; slots: string[]; translated: string };
const templateCache = new WeakMap<Messages, Template[]>();

/** Keys like "Updated {0}s ago" become regexes; `anchor` is a literal part used as a cheap pre-check. */
export function compileTemplates(dict: Messages): Template[] {
  const cached = templateCache.get(dict);
  if (cached) return cached;
  const templates: Template[] = [];
  for (const [key, translated] of Object.entries(dict)) {
    if (!/\{\d+\}/.test(key) || !translated) continue;
    const parts = key.split(/\{(\d+)\}/);
    const slots: string[] = [];
    let source = "^";
    let anchor = "";
    parts.forEach((part, index) => {
      if (index % 2 === 1) {
        slots.push(part);
        // A slot glued to a word ("trip{1}") is usually an English plural "s", which may be empty.
        source += /[A-Za-z]$/.test(parts[index - 1] ?? "") ? "(.*?)" : "(.+?)";
      } else {
        source += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (part.trim().length > anchor.trim().length) anchor = part;
      }
    });
    if (anchor.trim().length < 3) continue;
    templates.push({ anchor, pattern: new RegExp(`${source}$`), slots, translated });
  }
  templateCache.set(dict, templates);
  return templates;
}

function lookupTemplate(dict: Messages, core: string): string | null {
  for (const template of compileTemplates(dict)) {
    if (!core.includes(template.anchor)) continue;
    const match = template.pattern.exec(core);
    if (!match) continue;
    const values = new Map<string, string>();
    template.slots.forEach((slot, index) => {
      const value = match[index + 1];
      // English plural suffixes mean nothing in the translation; the translator already pluralised.
      if (!values.has(slot)) values.set(slot, value === "s" || value === "es" ? "" : value);
    });
    return template.translated.replace(/\{(\d+)\}/g, (whole, slot: string) => values.get(slot) ?? whole);
  }
  return null;
}

/** Translate `text` if it (or it minus a common suffix like ":" or " *") is in the catalogue. */
export function lookupText(dict: Messages, text: string): string | null {
  const core = text.replace(/\s+/g, " ").trim();
  if (!core || !/[A-Za-z]/.test(core)) return null;
  const direct = dict[core];
  if (direct) return replaceCore(text, core, direct);
  for (const suffix of SUFFIXES) {
    if (core.length > suffix.length && core.endsWith(suffix)) {
      const base = dict[core.slice(0, -suffix.length).trim()];
      if (base) return replaceCore(text, core, base + suffix);
    }
  }
  if (core.startsWith("* ")) {
    const base = dict[core.slice(2)];
    if (base) return replaceCore(text, core, `* ${base}`);
  }
  const templated = lookupTemplate(dict, core);
  return templated === null ? null : replaceCore(text, core, templated);
}

/** Keep the original leading/trailing whitespace around the translated core. */
function replaceCore(text: string, core: string, translated: string): string {
  const lead = text.match(/^\s*/)?.[0] ?? "";
  const trail = text.match(/\s*$/)?.[0] ?? "";
  return core === text ? translated : `${lead}${translated}${trail}`;
}

function isOptedOut(element: Element | null): boolean {
  if (!element) return true;
  if (SKIP_TAGS.has(element.tagName)) return true;
  return Boolean(element.closest(OPT_OUT_SELECTOR));
}

function translateTextNode(node: Text) {
  if (!messages) return;
  const current = node.data;
  const record = textRecords.get(node);
  if (record && current === record.translated) return;
  if (isOptedOut(node.parentElement)) return;
  const translated = lookupText(messages, current);
  if (translated === null || translated === current) {
    if (record) textRecords.delete(node);
    return;
  }
  textRecords.set(node, { original: current, translated });
  touchedTexts.add(new WeakRef(node));
  node.data = translated;
}

function translateAttributes(element: Element) {
  if (!messages) return;
  const names: string[] = [...ATTRIBUTES];
  if (element.tagName === "INPUT" && /^(button|submit|reset)$/i.test((element as HTMLInputElement).type)) names.push("value");
  let records = attrRecords.get(element);
  for (const name of names) {
    const current = element.getAttribute(name);
    if (!current) continue;
    const record = records?.get(name);
    if (record && current === record.translated) continue;
    const translated = lookupText(messages, current);
    if (translated === null || translated === current) continue;
    if (!records) {
      records = new Map();
      attrRecords.set(element, records);
      touchedElements.add(new WeakRef(element));
    }
    records.set(name, { original: current, translated });
    element.setAttribute(name, translated);
  }
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const rootElement = root.nodeType === Node.ELEMENT_NODE ? (root as Element) : null;
  if (rootElement && isOptedOut(rootElement)) return;
  if (rootElement) translateAttributes(rootElement);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        if (SKIP_TAGS.has(element.tagName) || element.matches(OPT_OUT_SELECTOR)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text);
    else translateAttributes(node as Element);
  }
}

function onMutations(mutations: MutationRecord[]) {
  for (const mutation of mutations) {
    if (mutation.type === "characterData") translateTextNode(mutation.target as Text);
    else if (mutation.type === "attributes") translateAttributes(mutation.target as Element);
    else mutation.addedNodes.forEach((node) => translateTree(node));
  }
}

/** Put every string we changed back to the English React rendered. */
function restoreOriginals() {
  for (const ref of touchedTexts) {
    const node = ref.deref();
    const record = node && textRecords.get(node);
    if (node && record && node.data === record.translated) node.data = record.original;
    if (node) textRecords.delete(node);
  }
  for (const ref of touchedElements) {
    const element = ref.deref();
    const records = element && attrRecords.get(element);
    if (element && records) {
      records.forEach((record, name) => {
        if (element.getAttribute(name) === record.translated) element.setAttribute(name, record.original);
      });
      attrRecords.delete(element);
    }
  }
  touchedTexts = new Set();
  touchedElements = new Set();
}

/** Apply `dict` to the whole page and keep it applied; pass null (English) to stop and restore. */
export function applyDomTranslation(dict: Messages | null) {
  if (typeof document === "undefined" || !document.body || typeof MutationObserver === "undefined") return;
  observer?.disconnect();
  observer = null;
  restoreOriginals();
  messages = dict && Object.keys(dict).length > 0 ? dict : null;
  if (!messages) return;
  translateTree(document.body);
  observer = new MutationObserver(onMutations);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRIBUTES, "value"]
  });
}
