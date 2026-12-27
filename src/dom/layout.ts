import type { Layout } from "../vim/engine";
import { hardLine, isBreak, nextChar, prevChar, type Span } from "../vim/text";
import type { TextBuffer } from "./buffer";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MAX_SKIP = 300;
/** Rows with more text than this are page layout, not data. */
const MAX_ROW_TEXT = 3000;

function sameRow(a: Box, b: Box): boolean {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return overlap > 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top);
}

function distance(box: Box, x: number): number {
  return Math.max(box.left - x, x - box.right, 0);
}

/**
 * Finds visual lines from the rendered text. Results are cached until `reset`,
 * which must be called whenever the page may have been laid out again.
 */
export class DomLayout implements Layout {
  private cache = new Map<number, Span[]>();
  private range = document.createRange();

  constructor(private buffer: TextBuffer) {}

  reset(buffer: TextBuffer): void {
    this.buffer = buffer;
    this.cache.clear();
  }

  /** Viewport rectangle of the character at pos. */
  charBox(pos: number): Box | null {
    const rects = this.rects(pos, nextChar(this.buffer.text, pos));
    if (!rects) return null;
    let best: DOMRect | undefined;
    for (const r of rects) if (r.height > 0 && (!best || (best.width === 0 && r.width > 0))) best = r;
    return best ?? null;
  }

  lineAt(pos: number): Span {
    const lines = this.linesOf(pos);
    let found = lines[0]!;
    for (const l of lines) if (l.start <= pos) found = l;
    return found;
  }

  xAt(pos: number): number {
    const b = this.charBox(pos);
    return b ? (b.left + b.right) / 2 : 0;
  }

  posAtX(line: Span, x: number): number {
    const t = this.buffer.text;
    if (line.end - line.start > 500) {
      // Very long unwrapped line: assume left-to-right and bisect.
      let lo = line.start;
      let hi = line.end - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const b = this.charBox(mid);
        if (b && b.right <= x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
    let best = line.start;
    let bestD = Infinity;
    for (let i = line.start; i < line.end; i = nextChar(t, i)) {
      const b = this.charBox(i);
      if (!b || b.right <= b.left) continue;
      const d = distance(b, x);
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    return best;
  }

  step(line: Span, dir: 1 | -1, x: number): Span | null {
    let next = this.adjacent(line, dir);
    if (!next) return null;
    const row = this.dataRow(line);
    if (row) {
      const cell = this.cell(line);
      if (cell?.contains(this.buffer.nodeAt(next.start))) return next;
      while (next && row.contains(this.buffer.nodeAt(next.start))) next = this.adjacent(next, dir);
    } else {
      const here = this.lineBox(line);
      for (let n = 0; next && here && n < MAX_SKIP; n++) {
        const box = this.lineBox(next);
        if (box && !sameRow(here, box)) break;
        next = this.adjacent(next, dir);
      }
    }
    return next && this.closestInRow(next, dir, x);
  }

  nthLine(n: number): Span {
    let line = this.lineAt(0);
    while (--n > 0) {
      const next = this.adjacent(line, 1);
      if (!next) break;
      line = next;
    }
    return line;
  }

  screenLine(where: "H" | "M" | "L", n: number, pos: number): Span | null {
    const x = this.xAt(pos);
    const visible: { line: Span; box: Box }[] = [];
    const t = this.buffer.text;
    for (let i = 0; i < t.length; ) {
      const { start, end } = hardLine(t, i);
      i = end + 1;
      if (start === end) continue;
      const a = this.charBox(start);
      const b = this.charBox(prevChar(t, end));
      if (!a || !b) continue;
      if (Math.max(a.bottom, b.bottom) < 0 || Math.min(a.top, b.top) > innerHeight) continue;
      for (const line of this.linesOf(start)) {
        const box = this.lineBox(line);
        if (box && box.top >= 0 && box.bottom <= innerHeight && box.right > 0 && box.left < innerWidth) {
          visible.push({ line, box });
        }
      }
    }
    // Prefer the column the cursor is in, and text that is not in a fixed header.
    const flowing = visible.filter((v) => this.isOnTop(v.line, v.box) && !this.isPinned(v.line));
    const column = flowing.filter((v) => distance(v.box, x) === 0);
    const lines = column.length ? column : flowing.length ? flowing : visible;
    if (!lines.length) return null;
    lines.sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);
    const last = lines.length - 1;
    if (where === "H") return lines[Math.min(n - 1, last)]!.line;
    if (where === "L") return lines[Math.max(last - n + 1, 0)]!.line;
    const mid = innerHeight / 2;
    const off = (b: Box) => Math.abs((b.top + b.bottom) / 2 - mid);
    return lines.reduce((a, b) => (off(b.box) < off(a.box) ? b : a)).line;
  }

  private isOnTop(line: Span, box: Box): boolean {
    const el = this.buffer.elementAt(line.start);
    const first = this.charBox(line.start) ?? box;
    const hit = document.elementFromPoint((first.left + first.right) / 2, (first.top + first.bottom) / 2);
    return !!hit && !!el && (hit.contains(el) || el.contains(hit));
  }

  private isPinned(line: Span): boolean {
    for (let el = this.buffer.elementAt(line.start); el; el = el.parentElement) {
      if (getComputedStyle(el).position === "fixed") return true;
    }
    return false;
  }

  private cell(line: Span): Element | null {
    return this.buffer.elementAt(line.start)?.closest("td, th") ?? null;
  }

  private dataRow(line: Span): Element | null {
    const row = this.cell(line)?.closest("tr") ?? null;
    return row && row.textContent.length <= MAX_ROW_TEXT ? row : null;
  }

  /** Of the lines side by side with `line`, the one nearest to x. */
  private closestInRow(line: Span, dir: 1 | -1, x: number): Span {
    const row = this.dataRow(line);
    const box = this.lineBox(line);
    if (!box) return line;
    let best = line;
    const first = this.cell(line);
    let bestD = distance((row && first?.getBoundingClientRect()) || box, x);
    const seen = new Set([first]);
    let next = this.adjacent(line, dir);
    for (let n = 0; next && n < MAX_SKIP; n++, next = this.adjacent(next, dir)) {
      let b = this.lineBox(next);
      if (row) {
        if (!row.contains(this.buffer.nodeAt(next.start))) break;
        const cell = this.cell(next);
        if (seen.has(cell)) continue;
        seen.add(cell);
        // Compare whole cells: their texts may have very different widths.
        if (b && cell) b = cell.getBoundingClientRect();
      } else if (!b || !sameRow(box, b)) break;
      const d = b ? distance(b, x) : Infinity;
      if (d < bestD) {
        bestD = d;
        best = next;
      }
    }
    return best;
  }

  /** Next or previous line in document order. */
  private adjacent(line: Span, dir: 1 | -1): Span | null {
    const lines = this.linesOf(line.start);
    const i = lines.findIndex((l) => l.start === line.start);
    const sibling = lines[i + dir];
    if (sibling) return sibling;
    const hard = hardLine(this.buffer.text, line.start);
    const other = dir === 1 ? hard.end + 1 : hard.start - 1;
    if (other < 0 || other >= this.buffer.text.length) return null;
    return this.linesOf(other).at(dir === 1 ? 0 : -1)!;
  }

  private lineBox(line: Span): Box | null {
    const a = this.charBox(line.start);
    const b = line.end > line.start ? this.charBox(prevChar(this.buffer.text, line.end)) : a;
    if (!a || !b) return a ?? b;
    return {
      left: Math.min(a.left, b.left),
      right: Math.max(a.right, b.right),
      top: Math.min(a.top, b.top),
      bottom: Math.max(a.bottom, b.bottom),
    };
  }

  private hasWidth(pos: number): boolean {
    const box = this.charBox(pos);
    return !!box && box.right > box.left;
  }

  /** Characters [a, b) must belong to one text node. */
  private rects(a: number, b: number): DOMRectList | null {
    const from = this.buffer.before(a);
    const to = this.buffer.after(Math.max(a, b - 1));
    if (!from || !to || !from.node.isConnected || to.offset > to.node.length) return null;
    this.range.setStart(from.node, from.offset);
    this.range.setEnd(to.node, to.offset);
    return this.range.getClientRects();
  }

  /** The visual lines of the hard line containing pos. */
  private linesOf(pos: number): Span[] {
    const t = this.buffer.text;
    const hard = hardLine(t, pos);
    const cached = this.cache.get(hard.start);
    if (cached) return cached;

    const starts = [hard.start];
    let current: Box | null = null;

    const add = (start: number, box: Box) => {
      if (!current) {
        current = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
        return;
      }
      // Superscripts may barely overlap the line, but continue to its right.
      const continues = box.left >= current.right - 1 && box.bottom > current.top && box.top < current.bottom;
      if (sameRow(current, box) || continues) {
        current.left = Math.min(current.left, box.left);
        current.right = Math.max(current.right, box.right);
        current.top = Math.min(current.top, box.top);
        current.bottom = Math.max(current.bottom, box.bottom);
      } else {
        starts.push(start);
        current = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      }
    };

    const walk = (a: number, b: number) => {
      const rects = this.rects(a, b);
      if (!rects) return;
      let union: Box | null = null;
      let single = true;
      for (const r of rects) {
        if (r.height === 0 || (r.width === 0 && rects.length > 1)) continue;
        if (!union) union = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        else if (sameRow(union, r)) {
          union.left = Math.min(union.left, r.left);
          union.right = Math.max(union.right, r.right);
        } else {
          single = false;
          break;
        }
      }
      if (!union) return;
      if (single || nextChar(t, a) >= b) {
        if (union.right <= union.left) return;
        // The space a line wraps on has no width and sits on the row above. It must
        // not start the new line, or that line would be measured on the wrong row.
        let start = a;
        while (start < b - 1 && t[start] === " " && !this.hasWidth(start)) start++;
        add(start, union);
        return;
      }
      let mid = (a + b) >> 1;
      while (mid > a && nextChar(t, prevChar(t, mid)) !== mid) mid--;
      if (mid === a) mid = nextChar(t, a);
      walk(a, mid);
      walk(mid, b);
    };

    for (let i = hard.start; i < hard.end; ) {
      const end = Math.min(this.buffer.runEnd(i), hard.end);
      walk(i, end);
      i = end;
    }

    const lines = starts.map((start, i) => {
      let end = starts[i + 1] ?? hard.end;
      while (end > start + 1 && end < hard.end && t[end - 1] === " ") end--;
      return { start, end };
    });
    // On an empty line the span is empty and starts on the break itself.
    if (hard.start === hard.end && !isBreak(t[hard.start])) lines[0]!.end = hard.end;
    this.cache.set(hard.start, lines);
    return lines;
  }
}
