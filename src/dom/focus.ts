const NOT_TEXT = new Set(["button", "checkbox", "radio", "submit", "reset", "image", "file", "color", "range"]);

/** The focused element, looking inside shadow roots (closed ones too). */
export function deepActiveElement(): Element | null {
  let el = document.activeElement;
  while (el instanceof HTMLElement) {
    const inner = chrome.dom.openOrClosedShadowRoot(el)?.activeElement;
    if (!inner) break;
    el = inner;
  }
  return el;
}

/** True if the element takes typed text, so that keys must be left alone. */
export function isEditable(el: Element | null): boolean {
  if (document.designMode === "on") return true;
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLInputElement) return !NOT_TEXT.has(el.type);
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el.isContentEditable || el.tagName === "EMBED" || el.tagName === "OBJECT") return true;
  return /^(textbox|searchbox|combobox)$/.test(el.getAttribute("role") ?? "");
}
