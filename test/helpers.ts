import { Engine, type Layout } from "../src/vim/engine";
import { Parser } from "../src/vim/parser";
import { hardLine, type Span } from "../src/vim/text";

/** Monospaced layout, wrapping every hard line at `width` characters. */
export function fakeLayout(text: string, width = Infinity): Layout {
  const lines: Span[] = [];
  for (let i = 0; i <= text.length; ) {
    const { end } = hardLine(text, i);
    for (let s = i; s < end || s === i; s += width) lines.push({ start: s, end: Math.min(end, s + width) });
    i = end + 1;
  }
  const index = (pos: number) => lines.findLastIndex((l) => l.start <= pos);
  return {
    lineAt: (p) => lines[index(p)]!,
    step: (l, dir) => lines[index(l.start) + dir] ?? null,
    xAt: (p) => p - lines[index(p)]!.start,
    posAtX: (l, x) => Math.max(l.start, Math.min(l.start + x, l.end - 1)),
    nthLine: (n) => lines[Math.min(n, lines.length) - 1]!,
    screenLine: () => lines[0]!,
  };
}

export class Harness {
  yanked: string | null = null;
  messages: string[] = [];
  engine: Engine;
  parser = new Parser();

  constructor(public text: string, cursor = 0, width?: number) {
    this.engine = new Engine({
      layout: fakeLayout(text, width),
      yank: (s) => (this.yanked = s),
      message: (s) => this.messages.push(s),
      scrollCursor: () => {},
      halfPage: (_d, _n, p) => p,
    });
    this.engine.setText(text, cursor, cursor);
  }

  /** Space-free key string; <Esc>, <Space>, <C-d> for special keys. */
  type(keys: string): this {
    for (const [k] of keys.matchAll(/<[A-Z][\w-]*>|./gsu)) {
      const key = { "<Esc>": "Escape", "<Space>": " ", "<C-d>": "C-d" }[k] ?? k;
      const r = this.parser.feed(key, this.engine.mode);
      if (r.kind === "command") this.engine.run(r.command);
    }
    return this;
  }

  get selected(): string | null {
    const s = this.engine.selection();
    return s && this.text.slice(s.start, s.end);
  }

  /** Text from the cursor on, for readable assertions. */
  get rest(): string {
    return this.text.slice(this.engine.cursor);
  }
}

export const vim = (text: string, cursor = 0, width?: number) => new Harness(text, cursor, width);
