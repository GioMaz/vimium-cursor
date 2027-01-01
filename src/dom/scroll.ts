import type { Box } from "./layout";

/** Time constant of the glide, in ms: about 95% of the way after three of these. */
const TAU = 70;
/** Used when the destination moves during a glide, to keep up with a held key. */
const TAU_FOLLOW = 30;
const MAX_MARGIN = 100;

type Axis = "x" | "y";

interface Glide {
  el: Element;
  axis: Axis;
  pos: number;
  target: number;
  tau: number;
  stuck: number;
}

const get = (el: Element, axis: Axis) => (axis === "y" ? el.scrollTop : el.scrollLeft);
const viewSize = (el: Element, axis: Axis) => (axis === "y" ? el.clientHeight : el.clientWidth);
const scrollSize = (el: Element, axis: Axis) => (axis === "y" ? el.scrollHeight : el.scrollWidth);

const isRoot = (el: Element) => el === (document.scrollingElement ?? document.documentElement);

function isScroller(el: Element, axis: Axis): boolean {
  if (scrollSize(el, axis) <= viewSize(el, axis)) return false;
  const style = getComputedStyle(el);
  const overflow = axis === "y" ? style.overflowY : style.overflowX;
  if (isRoot(el)) return overflow !== "hidden" && overflow !== "clip";
  return overflow === "auto" || overflow === "scroll";
}

/** Containers that scroll `el`, from the innermost to the page itself. */
export function scrollersOf(el: Element | null, axis: Axis): Element[] {
  const root = document.scrollingElement ?? document.documentElement;
  const found: Element[] = [];
  for (let e = el; e; e = e.parentElement) {
    if (e === root || e === document.documentElement) break;
    // When <html> does not clip, the overflow of <body> applies to the page.
    const propagated = e === document.body && getComputedStyle(document.documentElement).overflowY === "visible";
    if (!propagated && isScroller(e, axis)) found.push(e);
    if (getComputedStyle(e).position === "fixed") return found;
  }
  if (isScroller(root, axis)) found.push(root);
  return found;
}

/** The part of the viewport in which a container shows its content. */
export function viewBox(el: Element): Box {
  if (isRoot(el)) return { left: 0, top: 0, right: el.clientWidth, bottom: el.clientHeight };
  const r = el.getBoundingClientRect();
  const left = r.left + el.clientLeft;
  const top = r.top + el.clientTop;
  return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
}

/**
 * Smooth scrolling towards a destination that may change at any time. Each
 * frame covers a fixed share of the remaining distance, so holding a key glides
 * continuously and a long jump takes no longer than a short one.
 */
export class Scroller {
  private glides: Glide[] = [];
  private frame = 0;
  private lastTime = 0;
  /** Where each container scrolled since `mark` was before. */
  private origins: { el: Element; axis: Axis; pos: number }[] | null = null;

  constructor(private onFrame: () => void) {}

  cancel(): void {
    this.glides = [];
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Starts remembering scroll positions, for `restore`. */
  mark(): void {
    this.origins = [];
  }

  unmark(): void {
    this.origins = null;
  }

  /** Glides back to the positions at the time of `mark`. */
  restore(): void {
    for (const { el, axis, pos } of this.origins ?? []) {
      this.scrollBy(el, axis, pos - get(el, axis) - this.remaining(el, axis));
    }
  }

  /** Scroll distance still to be covered by a container. */
  private remaining(el: Element, axis: Axis): number {
    const g = this.glides.find((g) => g.el === el && g.axis === axis);
    return g ? g.target - get(el, axis) : 0;
  }

  /** Scrolls from wherever the container is heading. Returns the distance added. */
  scrollBy(el: Element, axis: Axis, delta: number): number {
    const max = scrollSize(el, axis) - viewSize(el, axis);
    const now = get(el, axis);
    const from = now + this.remaining(el, axis);
    // Right-to-left containers count from 0 down to -max.
    const rtl = axis === "x" && (now < 0 || getComputedStyle(el).direction === "rtl");
    const target = Math.max(rtl ? -max : 0, Math.min(from + delta, rtl ? 0 : max));
    if (Math.abs(target - from) < 1) return 0;
    if (this.origins && !this.origins.some((o) => o.el === el && o.axis === axis)) {
      this.origins.push({ el, axis, pos: from });
    }
    const g = this.glides.find((g) => g.el === el && g.axis === axis);
    if (g) {
      g.target = target;
      g.tau = Math.abs(target - now) < viewSize(el, axis) ? TAU_FOLLOW : TAU;
    } else this.glides.push({ el, axis, pos: now, target, tau: TAU, stuck: 0 });
    if (!this.frame) {
      this.lastTime = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
    return target - from;
  }

  /**
   * Brings a box (in current viewport coordinates) into view in all its containers.
   * "auto" keeps a margin around it; with "edge" it only has to be visible.
   */
  reveal(el: Element | null, box: Box, align: "auto" | "edge" | "z" | "t" | "b" = "auto"): void {
    for (const axis of ["y", "x"] as const) {
      const [a, b] = axis === "y" ? (["top", "bottom"] as const) : (["left", "right"] as const);
      let lo = box[a];
      let hi = box[b];
      const chain = scrollersOf(el, axis);
      // Where the box will be once the glides already under way are over.
      const pending = chain.map((s) => this.remaining(s, axis));
      let outer = pending.reduce((sum, d) => sum + d, 0);
      lo -= outer;
      hi -= outer;
      chain.forEach((s, i) => {
        outer -= pending[i]!;
        const view = viewBox(s);
        const start = view[a] - outer;
        const end = view[b] - outer;
        const size = end - start;
        const margin = align === "edge" ? 0 : Math.min(MAX_MARGIN, size * 0.15, Math.max(0, (size - (hi - lo)) / 2));
        const toStart = lo - (start + margin);
        const toEnd = hi - (end - margin);
        let delta = 0;
        if (axis === "y" && align !== "auto" && align !== "edge") {
          delta = align === "t" ? toStart : align === "b" ? toEnd : (lo + hi - start - end) / 2;
        } else if (toStart < 0 || toEnd > 0) {
          const off = toStart < 0 ? toStart : toEnd;
          // Far away: center it, as vim does.
          delta = axis === "y" && Math.abs(off) > size / 2 ? (lo + hi - start - end) / 2 : off;
        }
        const moved = delta ? this.scrollBy(s, axis, delta) : 0;
        lo -= moved;
        hi -= moved;
      });
    }
  }

  private tick = (time: number): void => {
    const dt = Math.min(Math.max(time - this.lastTime, 1), 50);
    this.lastTime = time;
    this.glides = this.glides.filter((g) => {
      const actual = get(g.el, g.axis);
      // The page moved it meanwhile, for example to keep content in place.
      if (Math.abs(actual - g.pos) > 1.5) {
        g.target += actual - g.pos;
        g.pos = actual;
      }
      const left = g.target - g.pos;
      const share = 1 - Math.exp(-dt / g.tau);
      const done = Math.abs(left) < 0.5;
      const wanted = done ? g.target : g.pos + left * share;
      // "instant" overrides a page's own `scroll-behavior: smooth`.
      g.el.scrollTo({ [g.axis === "y" ? "top" : "left"]: wanted, behavior: "instant" });
      const reached = get(g.el, g.axis);
      g.stuck = Math.abs(reached - wanted) > 1.5 ? g.stuck + 1 : 0;
      g.pos = g.stuck ? reached : wanted;
      return !done && g.stuck < 3 && g.el.isConnected;
    });
    this.onFrame();
    this.frame = this.glides.length ? requestAnimationFrame(this.tick) : 0;
  };
}
