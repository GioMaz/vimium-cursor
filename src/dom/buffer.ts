import { BLOCK, isBreak } from "../vim/text";

const SKIP = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "DATALIST",
  "METER", "PROGRESS", "IFRAME", "OBJECT", "EMBED", "CANVAS", "VIDEO", "AUDIO", "HEAD",
]);

const enum Space {
  Collapse,
  Preserve,
  /** white-space: pre-line */
  KeepNewlines,
}

export interface DomPoint {
  node: Text;
  offset: number;
}

/** The visible text of the page as one string, with a mapping to and from the DOM. */
export class TextBuffer {
  text = "";
  private nodes: Text[] = [];
  /** Per character: index into `nodes`, or -1 for a line break we inserted. */
  private owner: number[] = [];
  /** Per character: offset inside its text node. */
  private raw: number[] = [];
  /** Per node: its range of characters in the buffer. */
  private starts: number[] = [];
  private ends: number[] = [];
  private index = new Map<Node, number>();

  constructor(root: Node | null) {
    if (root) this.build(root);
  }

  /** The text node holding character i. */
  nodeAt(i: number): Text | null {
    const o = this.owner[i];
    return o === undefined || o < 0 ? null : this.nodes[o]!;
  }

  elementAt(i: number): Element | null {
    return this.nodeAt(i)?.parentElement ?? null;
  }

  /** DOM position just before character i. */
  before(i: number): DomPoint | null {
    const node = this.nodeAt(i);
    return node && { node, offset: this.raw[i]! };
  }

  /** DOM position just after character i. */
  after(i: number): DomPoint | null {
    const node = this.nodeAt(i);
    return node && { node, offset: this.raw[i]! + 1 };
  }

  /** End of the run of characters from i that share a text node. */
  runEnd(i: number): number {
    const o = this.owner[i];
    return o === undefined || o < 0 ? i + 1 : this.ends[o]!;
  }

  /** First character at or after a DOM position; the last one if there is none. */
  offsetOf(node: Node, offset: number): number {
    if (node.nodeType !== Node.TEXT_NODE) {
      const child = node.childNodes[offset];
      if (child) return this.firstFrom(child, false);
      return this.firstFrom(node, true);
    }
    const k = this.index.get(node);
    if (k === undefined) return this.firstFrom(node, false);
    let lo = this.starts[k]!;
    let hi = this.ends[k]!;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.raw[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** First character inside an element, or null if it has no visible text. */
  firstIn(el: Element): number | null {
    const i = this.firstFrom(el, false);
    const node = this.nodeAt(i);
    return node && el.contains(node) ? i : null;
  }

  /**
   * Translates an offset of `old` to this buffer. If its text node is gone,
   * uses the nearest preceding or following text that still exists.
   */
  translate(old: TextBuffer, pos: number): number {
    const at = old.before(pos) ?? old.before(pos - 1);
    if (!at) return Math.min(pos, this.text.length);
    if (this.index.has(at.node)) return this.offsetOf(at.node, at.offset);
    const k = old.index.get(at.node)!;
    for (let d = 1; d < old.nodes.length; d++) {
      const before = this.index.get(old.nodes[k - d]!);
      if (before !== undefined) return this.ends[before]! - 1;
      const after = this.index.get(old.nodes[k + d]!);
      if (after !== undefined) return this.starts[after]!;
    }
    return Math.min(pos, this.text.length);
  }

  private firstFrom(node: Node, skipInside: boolean): number {
    let lo = 0;
    let hi = this.nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const other = this.nodes[mid]!;
      const rel = node.compareDocumentPosition(other);
      const inside = other === node || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0;
      const isAfter = inside ? !skipInside : (rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      if (isAfter) hi = mid;
      else lo = mid + 1;
    }
    return lo < this.nodes.length ? this.starts[lo]! : Math.max(0, this.text.length - 1);
  }

  private build(root: Node): void {
    const out: string[] = [];
    const { owner, raw } = this;
    const found: Text[] = [];
    let needBlock = false;

    const push = (ch: string, o: number, r: number) => {
      out.push(ch);
      owner.push(o);
      raw.push(r);
    };
    const pop = () => {
      out.pop();
      owner.pop();
      raw.pop();
    };
    const trimSpace = () => {
      while (out.length && out[out.length - 1] === " ") pop();
    };
    const flushBlock = () => {
      needBlock = false;
      while (out.length && /^[\s]$/.test(out[out.length - 1]!)) pop();
      if (out.length) push(BLOCK, -1, 0);
    };

    const addText = (node: Text, space: Space) => {
      const data = node.data;
      const o = found.length;
      found.push(node);
      for (let i = 0; i < data.length; i++) {
        const c = data.charCodeAt(i);
        let ch = data[i]!;
        // Zero-width characters and soft hyphens would be invisible cursor stops.
        if (c === 0xad || c === 0x200b || c === 0xfeff || c === 0x2060 || c === 13) continue;
        if (c === 0x2029 || c === 0x2028) ch = " ";
        if (c === 32 || c === 9 || c === 10 || c === 12) {
          const keep = space === Space.Preserve || (space === Space.KeepNewlines && c === 10);
          if (!keep) {
            const last = out[out.length - 1];
            if (needBlock || last === undefined || last === " " || isBreak(last)) continue;
            ch = " ";
          }
        }
        if (needBlock) flushBlock();
        push(ch, o, i);
      }
    };

    const visit = (el: Element) => {
      if (SKIP.has(el.tagName) || el.namespaceURI === "http://www.w3.org/2000/svg") return;
      if (el.tagName === "BR") {
        trimSpace();
        if (needBlock || !out.length) return;
        // Two <br> in a row are how many pages separate paragraphs.
        if (out[out.length - 1] === "\n" && owner[owner.length - 1] === -1) needBlock = true;
        else push("\n", -1, 0);
        return;
      }
      if ((el as HTMLElement).isContentEditable) return;
      const style = getComputedStyle(el);
      const { display } = style;
      if (display === "none") return;
      if (display !== "contents" && !el.checkVisibility()) return;
      if (style.position === "absolute" && isScreenReaderOnly(el as HTMLElement, style)) return;

      const block = !(display.startsWith("inline") || display.startsWith("ruby") || display === "contents");
      const visible = style.visibility === "visible";
      const ws = style.whiteSpaceCollapse;
      const space =
        ws === "preserve" || ws === "break-spaces" ? Space.Preserve
        : ws === "preserve-breaks" ? Space.KeepNewlines
        : Space.Collapse;
      if (block) needBlock = true;
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (visible) addText(child as Text, space);
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          visit(child as Element);
        }
      }
      if (block) needBlock = true;
    };

    if (root.nodeType === Node.ELEMENT_NODE) visit(root as Element);
    while (out.length && /^\s$/.test(out[out.length - 1]!)) pop();

    // Keep only the nodes that ended up with characters.
    const renumber = new Map<number, number>();
    for (let i = 0; i < owner.length; i++) {
      const o = owner[i]!;
      if (o < 0) continue;
      let k = renumber.get(o);
      if (k === undefined) {
        k = this.nodes.length;
        renumber.set(o, k);
        this.nodes.push(found[o]!);
        this.index.set(found[o]!, k);
        this.starts.push(i);
        this.ends.push(i);
      }
      owner[i] = k;
      this.ends[k] = i + 1;
    }
    this.text = out.join("");
  }
}

function isScreenReaderOnly(el: HTMLElement, style: CSSStyleDeclaration): boolean {
  if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clip === "rect(1px, 1px, 1px, 1px)") return true;
  return style.overflow !== "visible" && (el.offsetWidth <= 1 || el.offsetHeight <= 1);
}
