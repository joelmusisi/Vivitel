#!/usr/bin/env node
/**
 * Lists the English UI text in src/ (JSX text, visible attributes, and string literals used as
 * labels/titles/messages) so translators have the full catalogue the runtime translator matches.
 *
 *   node scripts/extract-ui-strings.mjs            -> writes src/i18n/uiStrings.json
 *   node scripts/extract-ui-strings.mjs --stats    -> prints counts only
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(root, "src");
const outFile = path.join(srcDir, "i18n", "uiStrings.json");
const templatesFile = path.join(srcDir, "i18n", "uiTemplates.json");

const VISIBLE_ATTRS = new Set(["placeholder", "title", "aria-label", "alt", "label", "subtitle", "description", "emptyText", "emptyMessage", "heading", "helperText", "tooltip", "confirmText", "cancelText", "text"]);
const LABEL_PROPS = new Set(["label", "title", "header", "heading", "description", "subtitle", "placeholder", "message", "text", "hint", "help", "helper", "tooltip", "caption", "emptyText", "emptyMessage", "name", "group", "section", "summary", "detail", "lead", "eyebrow", "cta", "action", "buttonLabel", "confirmLabel", "cancelLabel", "unitLabel"]);
const MESSAGE_CALLS = new Set(["showToast", "setError", "setNotice", "setMessage", "setStatus", "setStatusMessage", "setSaveMessage", "setInfo", "setWarning", "alert", "confirm", "t", "translateNow", "toastError", "toastSuccess", "notify", "setFeedback", "setBanner", "setHint", "setToast"]);

const SKIP_DIRS = new Set(["i18n"]);

/** Heuristic: looks like human words, not code, ids, CSS classes, paths or URLs. */
export function isUiText(raw) {
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 400) return false;
  if (!/[A-Za-z]{2}/.test(text)) return false;
  if (/^(https?:|mailto:|data:|\/|\.\/|#|@)/.test(text)) return false;
  if (/^[a-z0-9]+([-_.:/][a-z0-9]+)+$/.test(text)) return false; // kebab/snake/paths/keys
  if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(text)) return false; // camelCase identifiers
  if (/^[A-Z0-9_]{2,}$/.test(text) && text.includes("_")) return false; // CONST_KEYS
  if (/^[\w-]+(\s+[\w-]+)*$/.test(text) && /(^|\s)[a-z]+(-[a-z0-9]+)+(\s|$)/.test(text) && !/[A-Z]/.test(text)) return false; // class lists
  if (/[{}<>;=]|=>|\$\{/.test(text)) return false;
  if (/^\d/.test(text) && !/[A-Za-z]{3}/.test(text)) return false;
  if (!/\s/.test(text) && text.includes("_")) return false; // Support_Notes, Voltage_Value_Source
  if (!/\s/.test(text) && /\d/.test(text) && /[A-Z]/.test(text) && text.length > 8) return false; // part/model numbers
  return true;
}

const norm = (s) => s.replace(/\s+/g, " ").trim();

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, files);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      files.push(full);
    }
  }
  return files;
}

/** `Updated ${secs}s ago` -> "Updated {0}s ago" when it reads like a sentence (not a class name or path). */
export function templatePattern(node) {
  let text = node.head.text;
  node.templateSpans.forEach((span, index) => {
    text += `{${index}}${span.literal.text}`;
  });
  text = norm(text);
  const literal = text.replace(/\{\d+\}/g, " ");
  const words = literal.match(/[A-Za-z]{3,}/g) ?? [];
  if (words.length < 2 || !/\s/.test(literal.trim())) return null;
  if (/[<>;=]|=>|^https?:|^\/|\.(csv|json|pdf|xlsx|png|zip)$/i.test(text)) return null;
  if (/^[a-z0-9]+(-[a-z0-9]+)+/.test(text) || /^[a-z]+[A-Z]/.test(text)) return null;
  return text;
}

function collect(file, found, templates) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const add = (value) => {
    const text = norm(value);
    if (isUiText(text)) found.add(text);
  };
  const addLiteral = (node) => {
    if (!node) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node.text);
    else if (ts.isTemplateExpression(node)) {
      const pattern = templatePattern(node);
      if (pattern) templates.add(pattern);
    }
    else if (ts.isConditionalExpression(node)) {
      addLiteral(node.whenTrue);
      addLiteral(node.whenFalse);
    } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
      addLiteral(node.right);
    } else if (ts.isParenthesizedExpression(node)) addLiteral(node.expression);
  };
  const visit = (node) => {
    if (ts.isJsxText(node)) add(node.text);
    else if (ts.isJsxExpression(node) && node.parent && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) addLiteral(node.expression);
    else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(source);
      if (VISIBLE_ATTRS.has(name) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) add(node.initializer.text);
        else if (ts.isJsxExpression(node.initializer)) addLiteral(node.initializer.expression);
      }
    } else if (ts.isPropertyAssignment(node)) {
      const key = node.name.getText(source).replace(/["']/g, "");
      if (LABEL_PROPS.has(key)) addLiteral(node.initializer);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source).split(".").pop();
      if (MESSAGE_CALLS.has(callee) && node.arguments[0]) addLiteral(node.arguments[0]);
    } else if (
      (ts.isArrayLiteralExpression(node.parent ?? node) || ts.isVariableDeclaration(node.parent ?? node) || ts.isCaseClause(node.parent ?? node) || ts.isReturnStatement(node.parent ?? node)) &&
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      /^[A-Z][a-z]/.test(node.text.trim())
    ) {
      // Option lists and label constants rendered as `{label}`: "Reminders due soon", "Bulk Search".
      add(node.text);
    } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      // `result.error ?? "Could not save."`
      const right = node.right;
      if ((ts.isStringLiteral(right) || ts.isNoSubstitutionTemplateLiteral(right)) && /\s/.test(right.text) && /[.!?]$/.test(right.text.trim())) add(right.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const found = new Set();
const templates = new Set();
const files = walk(srcDir);
for (const file of files) collect(file, found, templates);
const strings = [...found].sort((a, b) => a.localeCompare(b));
const patterns = [...templates].sort((a, b) => a.localeCompare(b));

if (process.argv.includes("--stats")) {
  const words = strings.reduce((n, s) => n + s.split(" ").length, 0);
  console.log(`${files.length} files, ${strings.length} strings, ${words} words, ${patterns.length} templates`);
} else {
  const toJson = (list) => `${JSON.stringify(list, null, 0).replace(/","/g, '",\n"')}\n`;
  fs.writeFileSync(outFile, toJson(strings));
  fs.writeFileSync(templatesFile, toJson(patterns));
  console.log(`wrote ${strings.length} strings and ${patterns.length} templates`);
}
