import { BLOCK, Cls, classOf, isBreak, isEmptyLine, nextChar, prevChar, type Span } from "./text";

/** May return t.length when there is no further word; callers clamp. */
export function wordForward(t: string, p: number, big: boolean): number {
  let i = p;
  const c = classOf(t, i, big);
  if (c !== Cls.Space) while (i < t.length && classOf(t, i, big) === c) i++;
  while (i < t.length && classOf(t, i, big) === Cls.Space) {
    if (i > p && isEmptyLine(t, i)) return i;
    i++;
  }
  return i;
}

export function wordEnd(t: string, p: number, big: boolean): number {
  let i = nextChar(t, p);
  while (i < t.length && classOf(t, i, big) === Cls.Space) i++;
  if (i >= t.length) return t.length - 1;
  const c = classOf(t, i, big);
  while (i + 1 < t.length && classOf(t, i + 1, big) === c) i++;
  return i;
}

export function wordBack(t: string, p: number, big: boolean): number {
  let i = p - 1;
  while (i >= 0 && classOf(t, i, big) === Cls.Space) {
    if (isEmptyLine(t, i)) return i;
    i--;
  }
  if (i < 0) return 0;
  const c = classOf(t, i, big);
  while (i > 0 && classOf(t, i - 1, big) === c) i--;
  return i;
}

export function wordEndBack(t: string, p: number, big: boolean): number {
  let i = p;
  const c = classOf(t, p, big);
  if (c !== Cls.Space) while (i >= 0 && classOf(t, i, big) === c) i--;
  else i--;
  while (i >= 0 && classOf(t, i, big) === Cls.Space) {
    if (isEmptyLine(t, i)) return i;
    i--;
  }
  return Math.max(0, i);
}

export function paragraphForward(t: string, p: number): number {
  for (let i = p; i < t.length; i++) {
    if (t[i] === BLOCK) return i + 1;
    if (i > p && isEmptyLine(t, i)) return i;
  }
  return t.length;
}

export function paragraphBack(t: string, p: number): number {
  for (let i = p - 1; i >= 0; i--) {
    if (t[i] === BLOCK && i + 1 < p) return i + 1;
    if (isEmptyLine(t, i)) return i;
  }
  return 0;
}

export type FindKind = "f" | "F" | "t" | "T";

/** Finds a character within a line. `repeat` makes t/T skip a match right next to the cursor. */
export function findChar(
  t: string,
  p: number,
  ch: string,
  kind: FindKind,
  count: number,
  line: Span,
  repeat = false,
): number | null {
  const forward = kind === "f" || kind === "t";
  const till = kind === "t" || kind === "T";
  const step = forward ? nextChar : prevChar;
  const same = (i: number) => t.startsWith(ch, i) || (ch === " " && t[i] === "\u00a0");
  let i = p;
  if (till && repeat && count === 1) {
    const n = step(t, i);
    if (n >= line.start && n < line.end && same(n)) i = n;
  }
  while (count > 0) {
    const n = step(t, i);
    if (n === i || n < line.start || n >= line.end) return null;
    i = n;
    if (same(i)) count--;
  }
  if (!till) return i;
  return forward ? prevChar(t, i) : nextChar(t, i);
}

const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export function matchBracket(t: string, p: number): number | null {
  for (let i = p; i < t.length && (i === p || !isBreak(t[i])); i++) {
    const ch = t[i]!;
    const other = PAIRS[ch] ?? CLOSERS[ch];
    if (!other) continue;
    const dir = ch in PAIRS ? 1 : -1;
    let depth = 0;
    for (let j = i; j >= 0 && j < t.length; j += dir) {
      if (t[j] === ch) depth++;
      else if (t[j] === other && --depth === 0) return j;
    }
    return null;
  }
  return null;
}

export interface Search {
  query: string;
  forward: boolean;
  wholeWord: boolean;
}

/** Literal search with smartcase: case matters only if the query has an uppercase letter. */
function toRegExp(s: Search): RegExp {
  let src = s.query.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/ /g, "[ \\u00a0]");
  if (s.wholeWord) src = `(?<![\\p{L}\\p{N}\\p{M}_])${src}(?![\\p{L}\\p{N}\\p{M}_])`;
  return new RegExp(src, /\p{Lu}/u.test(s.query) ? "gu" : "giu");
}

export function searchFrom(t: string, p: number, s: Search, forward: boolean): number | null {
  if (!s.query) return null;
  const re = toRegExp(s);
  if (forward) {
    re.lastIndex = nextChar(t, p);
    const m = re.exec(t);
    if (m) return m.index;
    re.lastIndex = 0;
    return re.exec(t)?.index ?? null;
  }
  let before: number | null = null;
  let last: number | null = null;
  for (const m of t.matchAll(re)) {
    if (m.index < p) before = m.index;
    else if (before !== null) break;
    last = m.index;
  }
  return before ?? last;
}

/** The word under the cursor, or the next one on the same hard line. */
export function wordUnder(t: string, p: number): Span | null {
  let i = p;
  while (i < t.length && !isBreak(t[i]) && classOf(t, i, false) !== Cls.Word) i++;
  if (i >= t.length || isBreak(t[i])) return null;
  let start = i;
  let end = i;
  while (start > 0 && classOf(t, start - 1, false) === Cls.Word) start--;
  while (end < t.length && classOf(t, end, false) === Cls.Word) end++;
  return { start, end };
}
