/**
 * Conventions for the text buffer shared by all vim logic.
 *
 * "\n" separates hard lines inside a block (<br>, newlines in <pre>).
 * U+2029 separates blocks (paragraphs, headings, list items, table cells).
 */
export const BLOCK = "\u2029";

export interface Span {
  /** Inclusive. */
  start: number;
  /** Exclusive. */
  end: number;
}

export function isBreak(ch: string | undefined): boolean {
  return ch === "\n" || ch === BLOCK;
}

export function isEmptyLine(t: string, i: number): boolean {
  return isBreak(t[i]) && (i === 0 || isBreak(t[i - 1]));
}

const EXTEND = /^[\p{M}\p{Emoji_Modifier}\u200d]/u;

function isLowSurrogate(t: string, i: number): boolean {
  const c = t.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff;
}

/** True if index i is inside a user-visible character rather than at its start. */
function isInside(t: string, i: number): boolean {
  if (i <= 0 || i >= t.length) return false;
  const c = t.charCodeAt(i);
  if (c < 0x300) return false;
  if (isLowSurrogate(t, i)) return true;
  if (isBreak(t[i - 1])) return false;
  return t[i - 1] === "\u200d" || EXTEND.test(String.fromCodePoint(t.codePointAt(i)!));
}

/** Moves i back to the start of the character containing it. */
export function snap(t: string, i: number): number {
  while (isInside(t, i)) i--;
  return i;
}

export function nextChar(t: string, i: number): number {
  if (i >= t.length) return t.length;
  i++;
  while (isInside(t, i)) i++;
  return i;
}

export function prevChar(t: string, i: number): number {
  return i <= 0 ? 0 : snap(t, i - 1);
}

/** The nearest offset the cursor may rest on: never on a line break, except on an empty line. */
export function clamp(t: string, i: number): number {
  i = Math.max(0, Math.min(i, t.length - 1));
  if (isBreak(t[i]) && !isEmptyLine(t, i)) i--;
  return Math.max(0, snap(t, i));
}

/** The text between the line breaks around i. */
export function hardLine(t: string, i: number): Span {
  let start = i;
  while (start > 0 && !isBreak(t[start - 1])) start--;
  let end = i;
  while (end < t.length && !isBreak(t[end])) end++;
  return { start, end };
}

const WORD = /^[\p{L}\p{N}\p{M}_]/u;

export enum Cls {
  Space,
  Word,
  Punct,
}

export function classOf(t: string, i: number, big: boolean): Cls {
  if (isLowSurrogate(t, i)) i--;
  const ch = t[i];
  if (ch === undefined || /\s/.test(ch)) return Cls.Space;
  if (big) return Cls.Word;
  return WORD.test(String.fromCodePoint(t.codePointAt(i)!)) ? Cls.Word : Cls.Punct;
}
