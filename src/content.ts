import { currentSite, isBlocked, onBlockedChange, setBlocked } from "./blocklist";
import { TextBuffer } from "./dom/buffer";
import { copyText } from "./dom/clipboard";
import { deepActiveElement, isEditable } from "./dom/focus";
import { DomLayout, type Box } from "./dom/layout";
import { Overlay } from "./dom/overlay";
import { Scroller, scrollersOf, viewBox } from "./dom/scroll";
import { TOGGLE, type StateMessage } from "./messages";
import { Engine } from "./vim/engine";
import { Parser } from "./vim/parser";
import { nextChar, prevChar, type Span } from "./vim/text";

interface Prompt {
  forward: boolean;
  count: number;
  yank: boolean;
  query: string;
  /** Match shown while typing. */
  preview: number | null;
}

const YANK_FLASH_MS = 160;
const MESSAGE_MS = 1800;

class VimCursor {
  private buffer = new TextBuffer(null);
  private layout = new DomLayout(this.buffer);
  private overlay = new Overlay();
  private scroller = new Scroller(() => this.drawCursor());
  private parser = new Parser();
  private engine: Engine;

  private stale = true;
  private buildMs = 0;
  private builtAt = -Infinity;
  /** The cursor has never been moved, so it may follow the user's scrolling. */
  private untouched = true;
  private prompt: Prompt | null = null;
  private note = "";
  private noteTimer = 0;
  private flashTimer = 0;
  /** A click that is waiting for the browser to update the selection. */
  private pendingClick: (() => void) | null = null;
  private drawFrame = 0;
  /** We put a selection on the page and must remove it. */
  private ownsSelection = false;
  /** The next draw must not scroll to the cursor. */
  private skipReveal = false;
  private swallowed = new Set<string>();
  private listeners = new AbortController();
  private observer = new MutationObserver((records) => {
    if (records.some((r) => !this.isOwnMutation(r))) {
      this.stale = true;
      this.scheduleDraw();
    }
  });

  constructor() {
    this.engine = new Engine({
      layout: this.layout,
      yank: (text, span) => this.yank(text, span),
      message: (text) => this.message(text),
      scrollCursor: (where) => {
        const box = this.layout.charBox(this.engine.cursor);
        if (box) this.scroller.reveal(this.buffer.elementAt(this.engine.cursor), box, where);
        this.skipReveal = true;
      },
      halfPage: (dir, count, pos, x) => this.halfPage(dir, count, pos, x),
    });
  }

  start(): void {
    const { signal } = this.listeners;
    const capture = { capture: true, signal };
    const passive = { capture: true, passive: true, signal };
    const stopGlide = () => this.scroller.cancel();
    const redraw = () => this.scheduleDraw();
    window.addEventListener("mouseup", (e) => this.onMouseUp(e), capture);
    window.addEventListener("mousedown", stopGlide, passive);
    window.addEventListener("wheel", stopGlide, passive);
    window.addEventListener("touchmove", stopGlide, passive);
    for (const type of ["scroll", "resize", "focus", "blur", "load", "transitionend", "toggle"]) {
      window.addEventListener(type, redraw, passive);
    }
    const ready = () => {
      this.observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "open"],
      });
      this.scheduleDraw();
    };
    if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", ready, { once: true, signal });
    else ready();
  }

  stop(): void {
    this.listeners.abort();
    this.observer.disconnect();
    this.scroller.cancel();
    cancelAnimationFrame(this.drawFrame);
    clearTimeout(this.noteTimer);
    clearTimeout(this.flashTimer);
    this.clearSelection();
    this.overlay.detach();
  }

  private isOwnMutation(r: MutationRecord): boolean {
    if (r.type !== "childList") return false;
    return [...r.addedNodes, ...r.removedNodes].every((n) => this.overlay.owns(n));
  }

  // --- Keyboard -----------------------------------------------------------

  onKeyDown(e: KeyboardEvent): void {
    if (!e.isTrusted || e.isComposing || e.key === "Process" || e.key === "Dead") return;
    if (/^(Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(e.key)) return;
    this.pendingClick?.();

    const active = deepActiveElement();
    if (isEditable(active)) {
      // The page gets Escape too, for example to close its suggestions.
      if (e.key === "Escape" && active instanceof HTMLElement) {
        active.blur();
        this.parser.reset();
        this.scheduleDraw();
      }
      return;
    }

    let key = e.key;
    if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (key === "d" || key === "u")) key = `C-${key}`;
    // AltGr types characters such as { and [ on many layouts.
    else if ((e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState("AltGraph")) return;

    const handled = key === "Enter" && this.canOpenLink(active) ? this.openLink(e.repeat) : this.handleKey(key);
    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.swallowed.add(e.code);
    }
  }

  onKeyUp(e: KeyboardEvent): void {
    if (this.swallowed.delete(e.code)) e.stopImmediatePropagation();
  }

  private canOpenLink(active: Element | null): boolean {
    if (this.prompt || this.parser.pending || this.engine.mode !== "normal") return false;
    // Enter belongs to a control that was reached with Tab.
    return !active?.matches("a[href], button, summary, input, [role=button], [role=link]") || !active.matches(":focus-visible");
  }

  /** Opens the link under the cursor. Returns false if there is none in sight. */
  private openLink(repeat: boolean): boolean {
    this.refresh();
    const pos = this.engine.cursor;
    const link = this.buffer.elementAt(pos)?.closest<HTMLAnchorElement>("a[href]");
    const box = link && this.layout.charBox(pos);
    if (!box || box.bottom <= 0 || box.top >= innerHeight || this.isClipped(pos, box)) return false;
    // A real click, so that the page's own link handling and target="_blank" work.
    if (!repeat) link.click();
    return true;
  }

  private handleKey(key: string): boolean {
    if (this.prompt) return this.promptKey(key);

    const result = this.parser.feed(key, this.engine.mode);
    if (result.kind === "unbound") return false;
    this.note = "";
    if (result.kind === "command") {
      this.refresh();
      this.settleUntouched();
      this.endFlash();
      const { command } = result;
      if (command.type === "search") {
        this.scroller.mark();
        this.prompt = {
          forward: command.forward,
          count: command.count ?? 1,
          yank: command.yank,
          query: "",
          preview: null,
        };
      } else {
        this.skipReveal = command.type === "escape";
        this.engine.run(command);
        this.afterMove(command.type === "halfPage" ? "edge" : "auto");
      }
    }
    this.drawStatus();
    return true;
  }

  private promptKey(key: string): boolean {
    const p = this.prompt!;
    if (key === "Escape" || (key === "Backspace" && !p.query)) {
      // Aborted: go back to exactly what was on screen before.
      this.prompt = null;
      this.scroller.restore();
      this.scroller.unmark();
      this.drawCursor();
    } else if (key === "Enter") {
      this.prompt = null;
      this.scroller.unmark();
      this.refresh();
      this.engine.search(p.query, p.forward, p.count, p.yank);
      this.afterMove();
    } else {
      if (key === "Backspace") p.query = p.query.slice(0, prevChar(p.query, p.query.length));
      else if (key === "C-u") p.query = "";
      else if (nextChar(key, 0) === key.length) p.query += key;
      else return key !== "Tab" && !/^F\d+$/.test(key);
      this.refresh();
      p.preview = p.query ? this.engine.preview(p.query, p.forward, p.count) : null;
      this.note = "";
      if (p.preview === null) this.scroller.restore();
      else this.revealAt(p.preview);
      this.drawCursor();
    }
    this.drawStatus();
    return true;
  }

  // --- Mouse --------------------------------------------------------------

  private onMouseUp(e: MouseEvent): void {
    if (!e.isTrusted || e.button !== 0) return;
    const { clientX, clientY } = e;
    // Let the browser settle the selection first. Keys may overtake timers, so
    // the next key press runs this too.
    const settle = () => {
      if (this.pendingClick !== settle) return;
      this.pendingClick = null;
      if (this.listeners.signal.aborted) return;
      if (isEditable(deepActiveElement())) return this.scheduleDraw();
      this.refresh();
      if (!this.buffer.text) return;
      const sel = getSelection();
      this.prompt = null;
      this.parser.reset();
      if (sel && !sel.isCollapsed && sel.anchorNode && sel.focusNode) {
        const a = this.buffer.offsetOf(sel.anchorNode, sel.anchorOffset);
        const f = this.buffer.offsetOf(sel.focusNode, sel.focusOffset);
        if (a !== f) {
          const t = this.buffer.text;
          // The browser's selection ends after the last character, vim's on it.
          if (f > a) this.engine.place(prevChar(t, f), a);
          else this.engine.place(f, prevChar(t, a));
          this.ownsSelection = true;
          this.untouched = false;
        }
      } else {
        const caret = document.caretPositionFromPoint(clientX, clientY);
        if (caret?.offsetNode.nodeType === Node.TEXT_NODE) {
          let pos = this.buffer.offsetOf(caret.offsetNode, caret.offset);
          // The caret goes to the nearest gap; the click was on the character before it.
          const prev = prevChar(this.buffer.text, pos);
          const box = this.layout.charBox(prev);
          if (box && clientX >= box.left && clientX < box.right && clientY >= box.top && clientY <= box.bottom) pos = prev;
          this.engine.place(pos);
          this.ownsSelection = false;
          this.untouched = false;
        } else if (this.engine.mode !== "normal") {
          this.engine.place(this.engine.cursor);
          this.ownsSelection = false;
        }
      }
      this.drawCursor();
      this.drawStatus();
    };
    this.pendingClick = settle;
    setTimeout(settle, 0);
  }

  // --- Engine host --------------------------------------------------------

  private yank(text: string, span: Span): void {
    // Highlight what is being copied for a moment.
    this.select(span.start, span.end, false);
    if (copyText(text)) {
      const lines = text.split("\n").length - 1;
      if (lines > 2) this.message(`${lines} lines yanked`);
    } else {
      this.message("Could not copy");
    }
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => this.endFlash(), YANK_FLASH_MS);
  }

  private endFlash(): void {
    clearTimeout(this.flashTimer);
    this.flashTimer = 0;
    if (this.engine.mode === "normal") this.clearSelection();
  }

  private halfPage(dir: 1 | -1, count: number, pos: number, x: number): number {
    const scroller = scrollersOf(this.buffer.elementAt(pos), "y")[0];
    const view = scroller ? viewBox(scroller) : { top: 0, bottom: innerHeight };
    const amount = ((view.bottom - view.top) / 2) * count;
    const start = this.layout.charBox(pos);
    if (!start) return pos;
    let line = this.layout.lineAt(pos);
    const column = Number.isFinite(x) ? x : this.layout.xAt(pos);
    for (let n = 0; n < 200 * count; n++) {
      const next = this.layout.step(line, dir, column);
      if (!next) break;
      line = next;
      const box = this.layout.charBox(line.start);
      if (!box) continue;
      const moved = (box.top - start.top) * dir;
      // Going backwards means that the text continues in another column.
      if (moved >= amount || moved < 0) break;
    }
    if (scroller) this.scroller.scrollBy(scroller, "y", amount * dir);
    if (x === -Infinity) return line.start;
    return x === Infinity ? prevChar(this.buffer.text, line.end) : this.layout.posAtX(line, x);
  }

  private message(text: string): void {
    this.note = text;
    clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => {
      this.note = "";
      this.drawStatus();
    }, MESSAGE_MS);
  }

  // --- Page state ---------------------------------------------------------

  /** Brings the text and the line cache up to date with the page, before a command. */
  private refresh(drawing = false): void {
    const now = performance.now();
    // Bound the share of time spent on this on pages that never stop changing.
    // Merely drawing needs new text only if the cursor lost its own.
    const rested = now - this.builtAt > this.buildMs * 5;
    const lost = !this.buffer.nodeAt(this.engine.cursor)?.isConnected;
    const due = drawing ? lost && rested : lost || rested;
    if (this.stale && due) {
      const next = new TextBuffer(document.body);
      const old = this.buffer;
      const { cursor, anchor } = this.engine;
      if (this.untouched) {
        const main = document.querySelector("main, [role=main], article") ?? document.querySelector("h1");
        const start = (main && next.firstIn(main)) ?? 0;
        this.engine.setText(next.text, start, start);
      } else {
        this.engine.setText(next.text, next.translate(old, cursor), next.translate(old, anchor));
      }
      this.buffer = next;
      this.stale = false;
      this.builtAt = performance.now();
      this.buildMs = this.builtAt - now;
    }
    this.layout.reset(this.buffer);
  }

  /** A cursor that was never used starts from what the user is looking at. */
  private settleUntouched(): void {
    if (!this.untouched || !this.buffer.text) return;
    this.untouched = false;
    const box = this.layout.charBox(this.engine.cursor);
    if (box && box.top >= 0 && box.bottom <= innerHeight) return;
    const line = this.layout.screenLine("H", 1, this.engine.cursor);
    if (line) this.engine.place(line.start);
  }

  // --- Drawing ------------------------------------------------------------

  private afterMove(align: "auto" | "edge" = "auto"): void {
    const span = this.engine.selection();
    if (span) this.select(span.start, span.end, this.engine.cursor < this.engine.anchor);
    else if (!this.flashTimer) this.clearSelection();
    if (!this.skipReveal) this.revealAt(this.engine.cursor, align);
    this.skipReveal = false;
    this.drawCursor();
  }

  private revealAt(pos: number, align: "auto" | "edge" = "auto"): void {
    const box = this.layout.charBox(pos);
    if (box) this.scroller.reveal(this.buffer.elementAt(pos), box, align);
  }

  private select(start: number, end: number, backward: boolean): void {
    // Line breaks we inserted have no DOM position: use the text next to them.
    while (start < end && !this.buffer.nodeAt(start)) start++;
    while (end > start && !this.buffer.nodeAt(end - 1)) end--;
    const a = this.buffer.before(start);
    const b = this.buffer.after(end - 1);
    if (end <= start || !a || !b) return;
    const [from, to] = backward ? [b, a] : [a, b];
    getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    this.ownsSelection = true;
  }

  private clearSelection(): void {
    if (!this.ownsSelection) return;
    this.ownsSelection = false;
    getSelection()?.removeAllRanges();
  }

  private scheduleDraw(): void {
    if (this.drawFrame) return;
    this.drawFrame = requestAnimationFrame(() => {
      this.drawFrame = 0;
      if (this.isActive()) this.refresh(true);
      this.drawCursor();
      this.drawStatus();
    });
  }

  /** False while the user types in a field or works in another frame. */
  private isActive(): boolean {
    const active = deepActiveElement();
    if (isEditable(active) || active instanceof HTMLIFrameElement) return false;
    return window === window.top || document.hasFocus();
  }

  private drawCursor(): void {
    if (!document.documentElement) return;
    this.overlay.attach();
    const pos = this.prompt?.preview ?? this.engine.cursor;
    const box = this.isActive() ? this.layout.charBox(pos) : null;
    this.overlay.showCursor(box && this.isClipped(pos, box) ? null : box);
  }

  /** True if the character is scrolled out of one of its containers. */
  private isClipped(pos: number, box: Box): boolean {
    const el = this.buffer.elementAt(pos);
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    return (
      scrollersOf(el, "y").some((s) => {
        const v = viewBox(s);
        return y < v.top || y > v.bottom;
      }) ||
      scrollersOf(el, "x").some((s) => {
        const v = viewBox(s);
        return x < v.left || x > v.right;
      })
    );
  }

  private drawStatus(): void {
    const { mode } = this.engine;
    let text = "";
    if (this.prompt) {
      const { forward, query, preview } = this.prompt;
      text = `${forward ? "/" : "?"}${query}▏${query && preview === null ? "  no match" : ""}`;
    } else {
      const name = mode === "visual" ? "VISUAL" : mode === "visualLine" ? "VISUAL LINE" : "";
      text = [name, this.parser.pending, this.note].filter(Boolean).join("  ");
    }
    this.overlay.showStatus(this.isActive() ? text : "");
  }
}

// --- Turning on and off ---------------------------------------------------

const site = currentSite();
let blocked = false;
let vim: VimCursor | null = null;

function report(): void {
  if (window !== window.top) return;
  const message: StateMessage = { type: "vim-cursor:state", blocked };
  chrome.runtime.sendMessage(message).catch(() => {});
}

function update(value: boolean): void {
  blocked = value;
  if (blocked) {
    vim?.stop();
    vim = null;
  } else if (!vim) {
    vim = new VimCursor();
    vim.start();
  }
  report();
}

// Added right away, before any page script runs, so that pages cannot get keys first.
window.addEventListener("keydown", (e) => vim?.onKeyDown(e), true);
window.addEventListener("keyup", (e) => vim?.onKeyUp(e), true);

onBlockedChange(site, update);
void isBlocked(site).then(update);

if (window === window.top) {
  chrome.runtime.onMessage.addListener((message) => {
    if (message === TOGGLE) void setBlocked(site, !blocked);
  });
  // Restored from the back/forward cache: the badge was reset meanwhile.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) void isBlocked(site).then(update);
  });
}
