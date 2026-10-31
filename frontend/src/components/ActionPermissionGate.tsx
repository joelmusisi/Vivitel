import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { canForAction } from "../utils/api";
import { actionKeyFromLabel, actionsForPage, findAction } from "../utils/actionAccess";
import { showToast } from "../utils/toast";

const SCOPE_SELECTOR = "[data-rbac-scope]";
const CONTROL_SELECTOR = 'button, [role="button"], [role="menuitem"]';
const LOCKED_ATTR = "data-rbac-locked";
const LOCKED_TITLE = "Your role does not include this button";

const labelOf = (el: HTMLElement) => {
  const text = actionKeyFromLabel(el.textContent ?? "");
  if (/[a-z]{2,}/.test(text)) return text;
  return actionKeyFromLabel(el.getAttribute("aria-label") ?? "") || actionKeyFromLabel(el.getAttribute("title") ?? "");
};

const lock = (el: HTMLElement) => {
  if (el.hasAttribute(LOCKED_ATTR)) {
    // React may have re-enabled it on re-render.
    if (el instanceof HTMLButtonElement && !el.disabled) el.disabled = true;
    return;
  }
  el.setAttribute(LOCKED_ATTR, el instanceof HTMLButtonElement && el.disabled ? "kept" : "set");
  el.setAttribute("data-rbac-title", el.getAttribute("title") ?? "");
  el.setAttribute("title", LOCKED_TITLE);
  el.setAttribute("aria-disabled", "true");
  if (el instanceof HTMLButtonElement) el.disabled = true;
};

const unlock = (el: HTMLElement) => {
  const state = el.getAttribute(LOCKED_ATTR);
  if (!state) return;
  const title = el.getAttribute("data-rbac-title") ?? "";
  if (title) el.setAttribute("title", title);
  else el.removeAttribute("title");
  el.removeAttribute("data-rbac-title");
  el.removeAttribute("aria-disabled");
  el.removeAttribute(LOCKED_ATTR);
  if (state === "set" && el instanceof HTMLButtonElement) el.disabled = false;
};

/**
 * Applies button rights from the role editor to the rendered page: a catalogued
 * button the account's roles do not grant is disabled and its clicks are blocked.
 * Buttons marked explicit in the catalogue are checked in page code instead.
 */
export function ActionPermissionGate({ authStamp }: { authStamp: number }) {
  const { pathname } = useLocation();

  useEffect(() => {
    const hasActions = actionsForPage(pathname).length > 0;
    const decisions = new Map<string, boolean>();
    const allowed = (key: string) => {
      const cached = decisions.get(key);
      if (cached !== undefined) return cached;
      const def = findAction(pathname, key);
      const result = !def || Boolean(def.explicit) || canForAction(pathname, key);
      decisions.set(key, result);
      return result;
    };

    const apply = () => {
      for (const scope of Array.from(document.querySelectorAll<HTMLElement>(SCOPE_SELECTOR))) {
        for (const el of Array.from(scope.querySelectorAll<HTMLElement>(CONTROL_SELECTOR))) {
          if (!hasActions) {
            unlock(el);
            continue;
          }
          const key = labelOf(el);
          if (key && !allowed(key)) lock(el);
          else unlock(el);
        }
      }
    };

    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        apply();
      });
    };
    apply();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-label"]
    });

    const blockLockedClick = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest(`[${LOCKED_ATTR}]`) : null;
      if (!target || !target.closest(SCOPE_SELECTOR)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "click") showToast(LOCKED_TITLE, "error");
    };
    document.addEventListener("click", blockLockedClick, true);
    document.addEventListener("pointerdown", blockLockedClick, true);

    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener("click", blockLockedClick, true);
      document.removeEventListener("pointerdown", blockLockedClick, true);
    };
  }, [pathname, authStamp]);

  return null;
}
