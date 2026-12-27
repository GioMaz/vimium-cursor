import { OBJECT_KEYS } from "./textobjects";

export type Mode = "normal" | "visual" | "visualLine";

export type Command = {
  /** Undefined when no count was typed. */
  count?: number;
  /** True when the command is the target of a pending `y`. */
  yank: boolean;
} & (
  | { type: "motion"; key: string; arg?: string }
  | { type: "object"; key: string; around: boolean }
  | { type: "search"; forward: boolean }
  | { type: "yankLines" }
  | { type: "yankSelection"; linewise: boolean }
  | { type: "mode"; key: "v" | "V" }
  | { type: "swap" }
  | { type: "escape" }
  | { type: "scroll"; key: "z" | "t" | "b" }
  | { type: "halfPage"; dir: 1 | -1 }
);

export type ParseResult =
  | { kind: "command"; command: Command }
  /** More keys are needed. */
  | { kind: "pending" }
  /** Taken by vim, but does nothing (edit commands, invalid sequences). */
  | { kind: "ignored" }
  /** Not a vim key: the page may have it. */
  | { kind: "unbound" };

const MOTIONS = new Set("hjklwbeWBE^$G;,nN*#{}%HML");
const G_MOTIONS: Record<string, string> = { g: "gg", e: "ge", E: "gE", _: "g_", j: "j", k: "k" };
/** Swallowed, so that a vim habit cannot trigger a destructive site shortcut. */
const EDIT_KEYS = new Set("iIaAoOdDcCxXpPrRsSuJ.~<>=");

export class Parser {
  private count1 = "";
  private count2 = "";
  private yank = false;
  private prefix = "";

  /** What has been typed so far, for display. */
  get pending(): string {
    return this.count1 + (this.yank ? "y" : "") + this.count2 + this.prefix;
  }

  reset(): void {
    this.count1 = this.count2 = this.prefix = "";
    this.yank = false;
  }

  /** `key` is a KeyboardEvent.key, or "C-d" / "C-u". */
  feed(key: string, mode: Mode): ParseResult {
    const hadPending = this.pending !== "";
    const result = this.step(key, mode);
    if (result.kind !== "pending") this.reset();
    return result.kind === "unbound" && hadPending ? { kind: "ignored" } : result;
  }

  private done<T extends { type: Command["type"] }>(part: T): ParseResult {
    const a = this.count1 ? Number(this.count1) : undefined;
    const b = this.count2 ? Number(this.count2) : undefined;
    const count = a === undefined && b === undefined ? undefined : Math.min((a ?? 1) * (b ?? 1), 99999);
    return { kind: "command", command: { ...part, count, yank: this.yank } as unknown as Command };
  }

  private step(key: string, mode: Mode): ParseResult {
    const visual = mode !== "normal";

    if (key === "Escape") {
      return visual || this.pending ? this.done({ type: "escape" }) : { kind: "unbound" };
    }

    const prefix = this.prefix;
    if (prefix) {
      if ("fFtT".includes(prefix)) return this.done({ type: "motion", key: prefix, arg: key });
      if (prefix === "g") {
        const motion = G_MOTIONS[key];
        return motion ? this.done({ type: "motion", key: motion }) : { kind: "ignored" };
      }
      if (prefix === "z") {
        return "ztb".includes(key) ? this.done({ type: "scroll", key }) : { kind: "ignored" };
      }
      return OBJECT_KEYS.includes(key)
        ? this.done({ type: "object", key, around: prefix === "a" })
        : { kind: "ignored" };
    }

    const digits = this.yank ? this.count2 : this.count1;
    if (/^[1-9]$/.test(key) || (key === "0" && digits)) {
      if (this.yank) this.count2 += key;
      else this.count1 += key;
      return { kind: "pending" };
    }

    if ("fFtTg".includes(key) || ((visual || this.yank) && (key === "i" || key === "a"))) {
      this.prefix = key;
      return { kind: "pending" };
    }
    if (key === "0" || MOTIONS.has(key)) return this.done({ type: "motion", key });
    if (key === "/" || key === "?") return this.done({ type: "search", forward: key === "/" });

    if (this.yank) return key === "y" ? this.done({ type: "yankLines" }) : { kind: "ignored" };

    switch (key) {
      case "z":
        this.prefix = key;
        return { kind: "pending" };
      case "y":
        if (visual) return this.done({ type: "yankSelection", linewise: false });
        this.yank = true;
        return { kind: "pending" };
      case "Y":
        return this.done(visual ? { type: "yankSelection", linewise: true } : { type: "yankLines" });
      case "v":
      case "V":
        return this.done({ type: "mode", key });
      case "C-d":
        return this.done({ type: "halfPage", dir: 1 });
      case "C-u":
        return this.done({ type: "halfPage", dir: -1 });
    }
    if (visual && (key === "o" || key === "O")) return this.done({ type: "swap" });
    return { kind: EDIT_KEYS.has(key) ? "ignored" : "unbound" };
  }
}
