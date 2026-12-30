import { describe, expect, test } from "bun:test";
import { BLOCK } from "../src/vim/text";
import { vim } from "./helpers";

const T = "foo bar-baz  qux";

describe("words", () => {
  test("w b e ge", () => {
    expect(vim(T).type("w").rest).toBe("bar-baz  qux");
    expect(vim(T).type("ww").rest).toBe("-baz  qux");
    expect(vim(T).type("4w").rest).toBe("qux");
    expect(vim(T).type("99w").rest).toBe("x");
    expect(vim(T).type("ee").engine.cursor).toBe(6);
    expect(vim(T, 13).type("b").rest).toBe("baz  qux");
    expect(vim(T, 13).type("ge").engine.cursor).toBe(10);
    expect(vim(T).type("b").engine.cursor).toBe(0);
  });
  test("W B E", () => {
    expect(vim(T).type("WW").rest).toBe("qux");
    expect(vim(T, 13).type("B").rest).toBe("bar-baz  qux");
    expect(vim(T, 4).type("E").engine.cursor).toBe(10);
  });
  test("cross blocks and stop on empty lines", () => {
    expect(vim(`one${BLOCK}two`).type("w").rest).toBe("two");
    expect(vim("a\n\nb").type("w").engine.cursor).toBe(2);
    expect(vim("a\n\nb").type("ww").rest).toBe("b");
    expect(vim("a\n\nb", 3).type("bb").engine.cursor).toBe(0);
  });
  test("accents and emoji are single characters", () => {
    expect(vim("perché no").type("e").rest).toBe("é no");
    expect(vim("a👍🏽b").type("l").rest).toBe("👍🏽b");
    expect(vim("a👍🏽b").type("ll").rest).toBe("b");
    expect(vim("a👍🏽b", 5).type("h").engine.cursor).toBe(1);
    expect(vim("a👍🏽b", 1).type("v").selected).toBe("👍🏽");
    expect(vim("e\u0301a").type("l").rest).toBe("a");
  });
});

describe("lines", () => {
  test("h and l stay on the visual line", () => {
    expect(vim("abcdef", 3, 3).type("h").engine.cursor).toBe(3);
    expect(vim("abcdef", 0, 3).type("9l").engine.cursor).toBe(2);
  });
  test("j k keep the column", () => {
    const t = "abcdef\nab\nabcdef";
    expect(vim(t, 4).type("j").engine.cursor).toBe(8);
    expect(vim(t, 4).type("jj").engine.cursor).toBe(14);
    expect(vim(t, 4).type("jjkk").engine.cursor).toBe(4);
    expect(vim(t, 0).type("$jj").engine.cursor).toBe(15);
    expect(vim(t, 4).type("k").engine.cursor).toBe(4);
  });
  test("0 sticks to the start of the line through j and k", () => {
    const t = "abc\n  def\nghi";
    expect(vim(t, 2).type("0j").engine.cursor).toBe(4);
    expect(vim(t, 2).type("0jj").engine.cursor).toBe(10);
    expect(vim(t, 12).type("0kk").engine.cursor).toBe(0);
    // Any other horizontal motion sets a new column.
    expect(vim(t, 2).type("0ljj").engine.cursor).toBe(11);
  });
  test("0 ^ $ gg G", () => {
    expect(vim("  ab cd", 5).type("0").engine.cursor).toBe(0);
    expect(vim("  ab cd", 5).type("^").engine.cursor).toBe(2);
    expect(vim("  ab cd").type("$").engine.cursor).toBe(6);
    expect(vim("a\nb\nc").type("G").rest).toBe("c");
    expect(vim("a\nb\nc").type("2G").rest).toBe("b\nc");
    expect(vim("a\nb\nc", 4).type("gg").engine.cursor).toBe(0);
  });
  test("paragraphs", () => {
    const t = `one two${BLOCK}three four${BLOCK}five`;
    expect(vim(t).type("}").rest).toStartWith("three");
    expect(vim(t).type("9}").rest).toBe("e");
    expect(vim(t, 14).type("{").rest).toStartWith("three");
    expect(vim(t, 14).type("{{").engine.cursor).toBe(0);
  });
});

describe("find", () => {
  test("f F t T with repeat", () => {
    const t = "a.b.c.d";
    expect(vim(t).type("f.").engine.cursor).toBe(1);
    expect(vim(t).type("2f.").engine.cursor).toBe(3);
    expect(vim(t).type("f.;;").engine.cursor).toBe(5);
    expect(vim(t).type("f.;,").engine.cursor).toBe(1);
    expect(vim(t).type("t.").engine.cursor).toBe(0);
    expect(vim(t).type("t.;").engine.cursor).toBe(2);
    expect(vim(t, 6).type("F.").engine.cursor).toBe(5);
    expect(vim(t, 6).type("T.;").engine.cursor).toBe(4);
    expect(vim(t).type("fz").engine.cursor).toBe(0);
  });
  test("%", () => {
    expect(vim("x (a (b) c) d").type("%").engine.cursor).toBe(10);
    expect(vim("x (a (b) c) d", 10).type("%").engine.cursor).toBe(2);
    expect(vim("x (a").type("%").engine.cursor).toBe(0);
  });
});

describe("search", () => {
  const t = "Foo bar foo barfoo foo";
  test("smartcase, wrapping, n and N", () => {
    const h = vim(t);
    h.engine.search("foo", true, 1, false);
    expect(h.engine.cursor).toBe(8);
    expect(h.type("n").engine.cursor).toBe(15);
    expect(h.type("nn").engine.cursor).toBe(0);
    expect(h.type("N").engine.cursor).toBe(19);
    h.engine.search("Foo", true, 1, false);
    expect(h.engine.cursor).toBe(0);
  });
  test("regex characters are literal", () => {
    const h = vim("a+b (c) a-b");
    h.engine.search("(c)", true, 1, false);
    expect(h.engine.cursor).toBe(4);
    h.engine.search("a-b", true, 1, false);
    expect(h.engine.cursor).toBe(8);
  });
  test("* and # match whole words", () => {
    expect(vim(t, 8).type("*").engine.cursor).toBe(19);
    expect(vim(t, 9).type("#").engine.cursor).toBe(0);
  });
  test("reports a miss", () => {
    const h = vim(t);
    h.engine.search("zzz", true, 1, false);
    expect(h.messages).toEqual(["Not found: zzz"]);
    expect(h.engine.cursor).toBe(0);
  });
});

describe("visual", () => {
  test("select, swap ends, leave", () => {
    expect(vim(T).type("ve").selected).toBe("foo");
    expect(vim(T, 4).type("vb").selected).toBe("foo b");
    expect(vim(T, 4).type("vlloh").selected).toBe(" bar");
    expect(vim(T).type("ve<Esc>").selected).toBeNull();
    expect(vim(T).type("vv").engine.mode).toBe("normal");
  });
  test("V takes visual lines", () => {
    expect(vim("abc\ndef\nghi", 5).type("V").selected).toBe("def");
    expect(vim("abc\ndef\nghi", 5).type("Vj").selected).toBe("def\nghi");
    expect(vim("abcdef", 4, 3).type("V").selected).toBe("def");
    expect(vim("abc\ndef").type("Vjv").selected).toBe("abc\nd");
  });
  test("yank returns to the start", () => {
    const h = vim(T).type("wvey");
    expect(h.yanked).toBe("bar");
    expect(h.engine.mode).toBe("normal");
    expect(h.engine.cursor).toBe(4);
    expect(vim(`ab${BLOCK}cd`).type("Vjy").yanked).toBe("ab\ncd\n");
  });
});

describe("yank operator", () => {
  test("motions", () => {
    expect(vim(T).type("yw").yanked).toBe("foo ");
    expect(vim(T).type("ye").yanked).toBe("foo");
    expect(vim(T, 4).type("yb").yanked).toBe("foo ");
    expect(vim(T).type("y$").yanked).toBe(T);
    expect(vim(T).type("yf-").yanked).toBe("foo bar-");
    expect(vim(T).type("yt-").yanked).toBe("foo bar");
    expect(vim(T, 15).type("yl").yanked).toBe("x");
    expect(vim("one\ntwo").type("yw").yanked).toBe("one");
    expect(vim("one\ntwo", 4).type("yw").yanked).toBe("two");
  });
  test("lines", () => {
    expect(vim("a\nb\nc").type("yy").yanked).toBe("a\n");
    expect(vim("a\nb\nc").type("2yy").yanked).toBe("a\nb\n");
    expect(vim("a\nb\nc").type("yj").yanked).toBe("a\nb\n");
    expect(vim("a\nb\nc", 2).type("yG").yanked).toBe("b\nc\n");
    expect(vim("a\nb\nc").type("Y").yanked).toBe("a\n");
  });
  test("failed motions yank nothing", () => {
    expect(vim(T).type("yfQ").yanked).toBeNull();
  });
});

describe("text objects", () => {
  test("words", () => {
    expect(vim(T, 5).type("yiw").yanked).toBe("bar");
    expect(vim(T, 1).type("yaw").yanked).toBe("foo ");
    expect(vim(T, 14).type("yaw").yanked).toBe("  qux");
    expect(vim(T, 5).type("yiW").yanked).toBe("bar-baz");
    expect(vim(T).type("viwiwiw").selected).toBe("foo bar");
    expect(vim(T).type("v2aw").selected).toBe("foo bar");
  });
  test("quotes", () => {
    const t = 'say "hi there" and "bye"';
    expect(vim(t, 7).type('yi"').yanked).toBe("hi there");
    expect(vim(t, 7).type('ya"').yanked).toBe('"hi there" ');
    expect(vim(t).type('yi"').yanked).toBe("hi there");
    expect(vim(t, 16).type('vi"').selected).toBe("bye");
  });
  test("brackets", () => {
    const t = "f(a, g(b, c), d) [x]";
    expect(vim(t, 7).type("yi(").yanked).toBe("b, c");
    expect(vim(t, 7).type("yab").yanked).toBe("(b, c)");
    expect(vim(t, 7).type("y2i(").yanked).toBe("a, g(b, c), d");
    expect(vim(t, 7).type("vi(i(").selected).toBe("a, g(b, c), d");
    expect(vim(t, 1).type("yi)").yanked).toBe("a, g(b, c), d");
    expect(vim(t, 15).type("yi(").yanked).toBe("a, g(b, c), d");
    expect(vim(t, 18).type("ya]").yanked).toBe("[x]");
    expect(vim(t, 18).type("yi{").yanked).toBeNull();
  });
  test("paragraphs", () => {
    const t = `one${BLOCK}two\nmore${BLOCK}three`;
    expect(vim(t, 5).type("yip").yanked).toBe("two\nmore\n");
    expect(vim(t, 5).type("vip").engine.mode).toBe("visualLine");
    expect(vim("a\nb\n\nc").type("yip").yanked).toBe("a\nb\n");
    expect(vim("a\nb\n\nc").type("yap").yanked).toBe("a\nb\n\n");
  });
});

test("an empty page is harmless", () => {
  expect(vim("").type("wjvGy").yanked).toBeNull();
});
