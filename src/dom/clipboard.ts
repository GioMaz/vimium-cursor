/**
 * Copies plain text by answering our own `copy` event. Unlike the async clipboard
 * API, this also works on http:// pages.
 *
 * The listeners are added when the content script loads, before any page script,
 * so the page neither sees nor changes what is copied.
 */
let pending: string | null = null;
let copied = false;

function intercept(e: Event): boolean {
  if (pending === null) return false;
  e.preventDefault();
  e.stopImmediatePropagation();
  return true;
}

// Cancelling `beforecopy` enables copying even where text is not selectable.
window.addEventListener("beforecopy", intercept, true);
window.addEventListener(
  "copy",
  (e) => {
    if (!intercept(e) || !e.clipboardData) return;
    e.clipboardData.setData("text/plain", pending!);
    copied = true;
  },
  true,
);

export function copyText(text: string): boolean {
  pending = text;
  copied = false;
  try {
    document.execCommand("copy");
  } finally {
    pending = null;
  }
  return copied;
}
