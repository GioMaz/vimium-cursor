import { BLOCK, Cls, classOf, hardLine, isBreak, isEmptyLine, type Span } from "./text";

export interface ObjectSpan extends Span {
  linewise?: boolean;
}

const BRACKETS: Record<string, [string, string]> = {
  "(": ["(", ")"], ")": ["(", ")"], b: ["(", ")"],
  "[": ["[", "]"], "]": ["[", "]"],
  "{": ["{", "}"], "}": ["{", "}"], B: ["{", "}"],
  "<": ["<", ">"], ">": ["<", ">"],
};

export const OBJECT_KEYS = "wWp\"'`" + Object.keys(BRACKETS).join("");

function word(t: string, p: number, around: boolean, big: boolean): Span | null {
  const line = hardLine(t, p);
  if (line.start === line.end) return null;
  const runEnd = (i: number) => {
    const c = classOf(t, i, big);
    while (i < line.end && classOf(t, i, big) === c) i++;
    return i;
  };
  const c = classOf(t, p, big);
  let start = p;
  while (start > line.start && classOf(t, start - 1, big) === c) start--;
  let end = runEnd(p);
  if (!around) return { start, end };
  if (c === Cls.Space) {
    if (end < line.end) end = runEnd(end);
  } else if (end < line.end && classOf(t, end, big) === Cls.Space) {
    end = runEnd(end);
  } else {
    while (start > line.start && classOf(t, start - 1, big) === Cls.Space) start--;
  }
  return { start, end };
}

function paragraph(t: string, p: number, around: boolean): ObjectSpan {
  const boundary = (i: number) => t[i] === BLOCK || isEmptyLine(t, i);
  let start = p;
  while (start > 0 && !boundary(start - 1)) start--;
  let end = p;
  while (end < t.length && !boundary(end)) end++;
  // Drop the line break that ends the last line before an empty one.
  if (end > start && t[end] === "\n" && t[end - 1] === "\n") end--;
  if (around) while (t[end] === "\n" && end + 1 < t.length && isBreak(t[end + 1])) end++;
  return { start, end: Math.max(end, start + 1), linewise: true };
}

function quoted(t: string, p: number, q: string, around: boolean): Span | null {
  const line = hardLine(t, p);
  const marks: number[] = [];
  for (let i = line.start; i < line.end; i++) if (t[i] === q) marks.push(i);
  for (let k = 0; k + 1 < marks.length; k += 2) {
    const open = marks[k]!;
    const close = marks[k + 1]!;
    if (p > close) continue;
    if (!around) return { start: open + 1, end: close };
    let end = close + 1;
    while (end < line.end && t[end] === " ") end++;
    return { start: open, end };
  }
  return null;
}

function bracketed(
  t: string,
  sel: Span,
  pair: [string, string],
  around: boolean,
  count: number,
): Span | null {
  const [open, close] = pair;
  let from = sel.start;
  const wide = sel.end - sel.start > 1;
  // On a closing bracket, start just inside it.
  let depth = 0;
  if (!wide && t[from] === close) from--;
  for (let i = from; i >= 0; i--) {
    if (t[i] === close) depth++;
    else if (t[i] === open) {
      if (depth > 0) {
        depth--;
        continue;
      }
      let d = 0;
      let j = i;
      for (; j < t.length; j++) {
        if (t[j] === open) d++;
        else if (t[j] === close && --d === 0) break;
      }
      if (j >= t.length || j < sel.end - 1) continue;
      const span = around ? { start: i, end: j + 1 } : { start: i + 1, end: j };
      // Repeating the object on an existing selection grows it to the next pair.
      if (wide && span.start >= sel.start && span.end <= sel.end) continue;
      if (--count === 0) return span;
    }
  }
  return null;
}

/** `sel` is the current selection, or the single character under the cursor. */
export function textObject(
  t: string,
  sel: Span,
  key: string,
  around: boolean,
  count: number,
): ObjectSpan | null {
  if (!t) return null;
  const p = sel.start;
  if (key === "w" || key === "W") {
    let span = word(t, p, around, key === "W");
    while (span && --count > 0 && span.end < t.length) {
      const next = word(t, span.end, around, key === "W");
      if (!next) break;
      span = { start: span.start, end: next.end };
    }
    return span;
  }
  if (key === "p") {
    const span = paragraph(t, p, around);
    while (--count > 0 && span.end + 1 < t.length) span.end = paragraph(t, span.end + 1, around).end;
    return span;
  }
  const pair = BRACKETS[key];
  if (pair) return bracketed(t, sel, pair, around, count);
  return quoted(t, p, key, around);
}
