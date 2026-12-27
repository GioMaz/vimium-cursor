import { expect, test } from "bun:test";
import { Parser, type Mode } from "../src/vim/parser";

function feed(keys: string[], mode: Mode = "normal") {
  const p = new Parser();
  let r;
  for (const k of keys) r = p.feed(k, mode);
  return { r: r!, pending: p.pending };
}

test("counts multiply across the operator", () => {
  const { r } = feed(["2", "y", "3", "w"]);
  expect(r).toEqual({ kind: "command", command: { type: "motion", key: "w", count: 6, yank: true } });
});

test("0 is a motion unless a count was started", () => {
  expect(feed(["0"]).r).toMatchObject({ command: { key: "0" } });
  expect(feed(["1", "0", "j"]).r).toMatchObject({ command: { key: "j", count: 10 } });
});

test("pending keys are shown and then cleared", () => {
  expect(feed(["3", "y", "i"]).pending).toBe("3yi");
  expect(feed(["3", "y", "i", "w"]).pending).toBe("");
});

test("find takes any character, digits included", () => {
  expect(feed(["f", "3"]).r).toMatchObject({ command: { key: "f", arg: "3" } });
});

test("edit keys are swallowed, others reach the page", () => {
  for (const k of ["i", "a", "o", "d", "x", "c", "p", "J"]) expect(feed([k]).r.kind).toBe("ignored");
  for (const k of ["Enter", "Tab", " ", "ArrowDown", "Escape", "m"]) expect(feed([k]).r.kind).toBe("unbound");
});

test("an unbound key after a prefix cancels it without leaking", () => {
  expect(feed(["g", "x"]).r.kind).toBe("ignored");
  expect(feed(["3", "Enter"]).r.kind).toBe("ignored");
});

test("i and a are text objects in visual mode only", () => {
  expect(feed(["i"], "visual").r.kind).toBe("pending");
  expect(feed(["a", "("], "visual").r).toMatchObject({ command: { type: "object", around: true, key: "(" } });
});
