import * as m from "./motions";
import type { Command, Mode } from "./parser";
import { BLOCK, clamp, isBreak, nextChar, prevChar, snap, type Span } from "./text";
import { textObject } from "./textobjects";

/** Visual lines, as rendered. A line's `end` leaves out the space it wraps on. */
export interface Layout {
  lineAt(pos: number): Span;
  /** The line below (1) or above (-1); `x` picks between lines that sit side by side. */
  step(line: Span, dir: 1 | -1, x: number): Span | null;
  xAt(pos: number): number;
  posAtX(line: Span, x: number): number;
  /** The nth line of the document, from 1, or the last one if there are fewer. */
  nthLine(n: number): Span;
  /** A line on screen: nth from the top, the middle, or nth from the bottom. */
  screenLine(where: "H" | "M" | "L", n: number, pos: number): Span | null;
}

export interface Host {
  layout: Layout;
  yank(text: string, span: Span): void;
  message(text: string): void;
  scrollCursor(where: "z" | "t" | "b"): void;
  /** Scrolls half a screen and returns the new cursor offset. */
  halfPage(dir: 1 | -1, count: number, pos: number, x: number): number;
}

type MotionType = "exclusive" | "inclusive" | "linewise";

interface Moved {
  pos: number;
  type: MotionType;
}

const LINEWISE = new Set(["j", "k", "gg", "G", "H", "M", "L"]);
const INCLUSIVE = new Set(["e", "E", "ge", "gE", "$", "g_", "f", "t", "%"]);
const FLIP = { f: "F", F: "f", t: "T", T: "t" } as const;

export class Engine {
  text = "";
  mode: Mode = "normal";
  cursor = 0;
  anchor = 0;

  /** Horizontal position kept by j/k; -Infinity after `0` and Infinity after `$`. */
  private wantX: number | null = null;
  private lastFind: { kind: m.FindKind; ch: string } | null = null;
  private lastSearch: m.Search | null = null;

  constructor(private host: Host) {}

  /** Replaces the text after the page changed; offsets are already translated. */
  setText(text: string, cursor: number, anchor: number): void {
    this.text = text;
    this.cursor = clamp(text, cursor);
    this.anchor = clamp(text, anchor);
  }

  place(cursor: number, anchor?: number): void {
    this.cursor = clamp(this.text, cursor);
    this.wantX = null;
    this.mode = anchor === undefined ? "normal" : "visual";
    this.anchor = anchor === undefined ? this.cursor : clamp(this.text, anchor);
  }

  /** The highlighted text, or null in normal mode. */
  selection(): Span | null {
    if (this.mode === "normal") return null;
    const lo = Math.min(this.anchor, this.cursor);
    const hi = Math.max(this.anchor, this.cursor);
    if (this.mode === "visual") return { start: lo, end: nextChar(this.text, hi) };
    return this.linesSpan(lo, hi);
  }

  run(cmd: Command): void {
    if (!this.text) return;
    switch (cmd.type) {
      case "motion": {
        const moved = this.motion(cmd.key, cmd.count, cmd.arg, cmd.yank);
        if (moved) this.apply(moved, cmd.yank, cmd.key);
        break;
      }
      case "object":
        this.object(cmd.key, cmd.around, cmd.count ?? 1, cmd.yank);
        break;
      case "yankLines": {
        const { layout } = this.host;
        let last = layout.lineAt(this.cursor);
        const x = layout.xAt(this.cursor);
        for (let n = cmd.count ?? 1; n > 1; n--) last = layout.step(last, 1, x) ?? last;
        this.yank(this.linesSpan(this.cursor, last.start), true);
        break;
      }
      case "yankSelection": {
        const linewise = cmd.linewise || this.mode === "visualLine";
        const lo = Math.min(this.anchor, this.cursor);
        const hi = Math.max(this.anchor, this.cursor);
        this.yank(linewise ? this.linesSpan(lo, hi) : this.selection()!, linewise);
        this.place(lo);
        break;
      }
      case "mode": {
        const mode = cmd.key === "v" ? "visual" : "visualLine";
        if (this.mode === "normal") this.anchor = this.cursor;
        this.mode = this.mode === mode ? "normal" : mode;
        break;
      }
      case "swap":
        [this.anchor, this.cursor] = [this.cursor, this.anchor];
        this.wantX = null;
        break;
      case "escape":
        this.mode = "normal";
        break;
      case "scroll":
        this.host.scrollCursor(cmd.key);
        break;
      case "halfPage":
        this.wantX ??= this.host.layout.xAt(this.cursor);
        this.cursor = clamp(
          this.text,
          this.host.halfPage(cmd.dir, cmd.count ?? 1, this.cursor, this.wantX),
        );
        break;
      case "search":
        // The prompt collects the query and calls search().
        break;
    }
  }

  /** Where a search would land, without moving. */
  preview(query: string, forward: boolean, count = 1): number | null {
    return this.repeatSearch({ query, forward, wholeWord: false }, forward, count);
  }

  /** Runs a search from the prompt. An empty query repeats the previous one. */
  search(query: string, forward: boolean, count: number, yank: boolean): void {
    if (query) this.lastSearch = { query, forward, wholeWord: false };
    else if (this.lastSearch) this.lastSearch = { ...this.lastSearch, forward };
    const moved = this.motion("n", count, undefined, yank);
    if (moved) this.apply(moved, yank, "n");
  }

  private linesSpan(a: number, b: number): Span {
    const first = this.host.layout.lineAt(Math.min(a, b));
    const last = this.host.layout.lineAt(Math.max(a, b));
    return { start: first.start, end: Math.max(last.end, first.start) };
  }

  private yank(span: Span, linewise: boolean): void {
    const text = this.text.slice(span.start, span.end).replaceAll(BLOCK, "\n");
    this.host.yank(linewise ? text + "\n" : text, span);
  }

  private apply({ pos, type }: Moved, yank: boolean, key: string): void {
    const from = this.cursor;
    if (!yank) {
      this.cursor = clamp(this.text, pos);
      return;
    }
    this.wantX = null;
    if (type === "linewise") {
      this.yank(this.linesSpan(from, clamp(this.text, pos)), true);
      if (pos < from) this.cursor = clamp(this.text, pos);
      return;
    }
    const start = Math.min(from, pos);
    let end = Math.max(from, pos);
    if (type === "inclusive") end = nextChar(this.text, end);
    // Like vim, `yw` and `y}` stop before the line break they would end on.
    if ("wW}".includes(key)) while (end > start && isBreak(this.text[end - 1])) end--;
    if (end > start) this.yank({ start, end }, false);
    this.cursor = clamp(this.text, start);
  }

  private object(key: string, around: boolean, count: number, yank: boolean): void {
    const t = this.text;
    let sel: Span = this.selection() ?? { start: this.cursor, end: nextChar(t, this.cursor) };
    // On an existing forward selection, `iw` and `ip` extend it from its end.
    const extend =
      this.mode !== "normal" && this.cursor > this.anchor && "wWp".includes(key) && sel.end < t.length;
    if (extend) {
      let at = nextChar(t, this.cursor);
      while (at < t.length - 1 && isBreak(t[at])) at++;
      sel = { start: at, end: nextChar(t, at) };
    }
    const span = textObject(t, sel, key, around, count);
    if (!span || span.end <= span.start) return;
    if (yank) {
      this.yank(span, !!span.linewise);
      this.cursor = clamp(t, span.start);
      return;
    }
    this.wantX = null;
    if (!extend) this.anchor = clamp(t, span.start);
    this.cursor = clamp(t, prevChar(t, span.end));
    this.mode = span.linewise ? "visualLine" : "visual";
  }

  private motion(key: string, count: number | undefined, arg: string | undefined, yank: boolean): Moved | null {
    const n = count ?? 1;
    const pos = this.target(key, count, n, arg, yank);
    if (key !== "j" && key !== "k") this.wantX = key === "$" ? Infinity : key === "0" ? -Infinity : null;
    if (pos === null) return null;
    let type: MotionType = LINEWISE.has(key) ? "linewise" : INCLUSIVE.has(key) ? "inclusive" : "exclusive";
    if ((key === ";" || key === ",") && this.lastFind) {
      type = pos > this.cursor ? "inclusive" : "exclusive";
    }
    return { pos, type };
  }

  private target(
    key: string,
    count: number | undefined,
    n: number,
    arg: string | undefined,
    yank: boolean,
  ): number | null {
    const t = this.text;
    const p = this.cursor;
    const { layout } = this.host;
    const line = () => layout.lineAt(p);
    const lastOf = (l: Span) => Math.max(l.start, prevChar(t, l.end));
    const firstOf = (l: Span) => {
      let i = l.start;
      while (i < l.end - 1 && /\s/.test(t[i]!)) i++;
      return i;
    };
    const repeat = (fn: (i: number) => number, limit = n) => {
      let i = p;
      for (let k = 0; k < limit; k++) {
        const next = fn(i);
        if (next === i) break;
        i = next;
        if (i >= t.length) break;
      }
      return i;
    };

    switch (key) {
      case "h": {
        const { start } = line();
        return repeat((i) => (i > start ? prevChar(t, i) : i));
      }
      case "l": {
        const l = line();
        // An operator may reach past the last character, so that `yl` works there.
        const max = Math.max(p, yank ? l.end : lastOf(l));
        return repeat((i) => (i < max ? nextChar(t, i) : i));
      }
      case "j":
      case "k": {
        this.wantX ??= layout.xAt(p);
        const x = this.wantX;
        const pickX = Number.isFinite(x) ? x : layout.xAt(p);
        let l = line();
        let moved = false;
        for (let k = 0; k < n; k++) {
          const next = layout.step(l, key === "j" ? 1 : -1, pickX);
          if (!next) break;
          l = next;
          moved = true;
        }
        if (!moved) return null;
        if (x === -Infinity) return l.start;
        return x === Infinity ? lastOf(l) : layout.posAtX(l, x);
      }
      case "w":
      case "W":
        return repeat((i) => m.wordForward(t, i, key === "W"));
      case "b":
      case "B":
        return repeat((i) => m.wordBack(t, i, key === "B"));
      case "e":
      case "E":
        return repeat((i) => m.wordEnd(t, i, key === "E"));
      case "ge":
      case "gE":
        return repeat((i) => m.wordEndBack(t, i, key === "gE"));
      case "0":
        return line().start;
      case "^":
        return firstOf(line());
      case "$":
      case "g_": {
        let l = line();
        const x = layout.xAt(p);
        for (let k = 1; k < n; k++) l = layout.step(l, 1, x) ?? l;
        return lastOf(l);
      }
      case "gg":
        return firstOf(layout.nthLine(n));
      case "G":
        return firstOf(count === undefined ? layout.lineAt(clamp(t, t.length - 1)) : layout.nthLine(n));
      case "H":
      case "M":
      case "L": {
        const l = layout.screenLine(key, n, p);
        return l && firstOf(l);
      }
      case "{":
        return repeat((i) => m.paragraphBack(t, i));
      case "}":
        return repeat((i) => m.paragraphForward(t, i));
      case "%":
        return m.matchBracket(t, p);
      case "f":
      case "F":
      case "t":
      case "T":
        this.lastFind = { kind: key, ch: arg! };
        return m.findChar(t, p, arg!, key, n, line());
      case ";":
      case ",": {
        if (!this.lastFind) return null;
        const { kind, ch } = this.lastFind;
        return m.findChar(t, p, ch, key === ";" ? kind : FLIP[kind], n, line(), true);
      }
      case "n":
      case "N":
        if (!this.lastSearch) return null;
        return this.repeatSearch(this.lastSearch, this.lastSearch.forward === (key === "n"), n);
      case "*":
      case "#": {
        const w = m.wordUnder(t, p);
        if (!w) return null;
        this.lastSearch = { query: t.slice(w.start, w.end), forward: key === "*", wholeWord: true };
        // Start from the word itself, so that `#` does not find the word it is on.
        return this.repeatSearch(this.lastSearch, key === "*", n, key === "#" ? Math.min(p, w.start) : p);
      }
    }
    return null;
  }

  private repeatSearch(s: m.Search, forward: boolean, n: number, from = this.cursor): number | null {
    let i = from;
    for (let k = 0; k < Math.min(n, 1000); k++) {
      const next = m.searchFrom(this.text, i, s, forward);
      if (next === null) {
        this.host.message(`Not found: ${s.query}`);
        return null;
      }
      i = next;
    }
    return snap(this.text, i);
  }
}
