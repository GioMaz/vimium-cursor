/**
 * Drives the built extension in the installed Chrome. `bun run test:e2e` runs it
 * through all.ts, in parallel shards; `bun e2e/run.ts [name filter]` runs it alone.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer, { type KeyInput, type Page } from "puppeteer-core";

const html = await Bun.file(join(import.meta.dir, "fixture.html")).text();
const server = Bun.serve({
  port: 0,
  fetch: (req) =>
    new URL(req.url).pathname === "/frame"
      ? new Response(`<iframe src="/" width=800 height=500></iframe><p>outer</p>`, { headers: { "content-type": "text/html" } })
      : new Response(html, { headers: { "content-type": "text/html" } }),
});
const url = `http://localhost:${server.port}/`;

const profile = await mkdtemp(join(tmpdir(), "vim-cursor-e2e-"));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
  headless: !process.env.HEADFUL,
  userDataDir: profile,
  pipe: true,
  enableExtensions: [resolve("dist")],
  defaultViewport: { width: 900, height: 700 },
});

let failed = 0;
const only = process.argv[2];
const [shard, shards] = (process.env.SHARD ?? "0/1").split("/").map(Number) as [number, number];
let index = 0;

function eq(actual: unknown, expected: unknown, what = "value"): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}
function ok(cond: unknown, what: string): void {
  if (!cond) throw new Error(what);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Types a key string; <Name> for special keys. */
async function keys(page: Page, s: string): Promise<void> {
  for (const [k] of s.matchAll(/<[A-Z][\w-]*>|./gsu)) {
    if (k === "<C-d>" || k === "<C-u>") {
      await page.keyboard.down("Control");
      await page.keyboard.press(k[3] as KeyInput);
      await page.keyboard.up("Control");
    } else await page.keyboard.press((k.length > 2 ? k.slice(1, -1) : k) as KeyInput);
  }
}
const selected = (page: Page) => page.evaluate(() => getSelection()!.toString());

/** Reads the clipboard by pasting it into a scratch page. */
async function clipboard(page: Page): Promise<string> {
  const scratch = await browser.newPage();
  await scratch.goto("data:text/html,<textarea autofocus></textarea>");
  await scratch.focus("textarea");
  await scratch.keyboard.down("Control");
  await scratch.keyboard.press("v");
  await scratch.keyboard.up("Control");
  const text = await scratch.$eval("textarea", (t) => t.value);
  await scratch.close();
  await page.bringToFront();
  return text;
}

/** Searches for a unique string, to put the cursor on it. */
async function goto(page: Page, text: string): Promise<void> {
  await keys(page, `/${text}<Enter>`);
}

async function test(name: string, fn: (page: Page) => Promise<void>, path = ""): Promise<void> {
  if (only && !name.includes(only)) return;
  if (index++ % shards !== shard) return;
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await page.goto(url + path);
    await page.waitForSelector("vim-cursor-overlay", { timeout: 5000 });
    await sleep(60);
    await fn(page);
    eq(errors, [], "page errors");
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
    await page.screenshot({ path: join(tmpdir(), `vim-cursor-e2e-failure-${shard}.png`) }).catch(() => {});
  }
  await page.close();
}

await test("starts at the main content and collapses whitespace", async (page) => {
  await keys(page, "v$");
  eq((await selected(page)).replace(/\s+/g, " "), "Hello vim cursor");
  await keys(page, "y");
  eq(await clipboard(page), "Hello vim cursor");
});

await test("words, across inline elements", async (page) => {
  await keys(page, "wve");
  eq(await selected(page), "vim");
  await keys(page, "<Escape>");
  eq(await selected(page), "");
  await goto(page, "the lazy");
  await keys(page, "bv2e");
  eq(await selected(page), "over the");
});

await test("visual lines follow the wrapping", async (page) => {
  await goto(page, "quick");
  await keys(page, "V");
  const first = await selected(page);
  const lines = await page.evaluate(() => {
    const r = getSelection()!.getRangeAt(0).getClientRects();
    return new Set([...r].map((x) => Math.round(x.top))).size;
  });
  eq(lines, 1, "rows selected");
  ok(first.startsWith("The quick") && first.length < 50, `one line: ${first}`);
  await keys(page, "j");
  const two = await selected(page);
  ok(two.length > first.length && !two.endsWith("dawn."), `two lines: ${two}`);
  await keys(page, "<Escape>");
  await goto(page, "wizards");
  await keys(page, "yy");
  const line = await clipboard(page);
  ok(line.includes("wizards") && line.endsWith("\n") && line.length < 50, `yy: ${line}`);
});

await test("j and k visit every rendered row once", async (page) => {
  const problems: string[] = [];
  for (let width = 200; width <= 600; width += 23) {
    const rows = await page.evaluate((width) => {
      document.querySelector("#rows")?.remove();
      const words = "The quick brown fox jumps over a lazy dog, while seven tiny wizards box quietly near the river ";
      document.querySelector("#title")!.insertAdjacentHTML(
        "afterend",
        `<div id="rows" style="width:${width}px"><p>START ${words.repeat(3)}</p>
         <p style="line-height:1">${words} <b>${words}</b> <a href="#q">${words}</a><sup>[2]</sup> ${words}</p>
         <p style="font:20px/1.1 serif">${words}<code>${words}</code> ${words} FINISH</p></div>`,
      );
      // Rendered rows, found independently of the extension: one per distinct baseline of a word.
      const tops: number[] = [];
      for (const p of document.querySelectorAll("#rows p")) {
        const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let last = -Infinity;
        while (w.nextNode()) {
          if (w.currentNode.parentElement!.tagName === "SUP") continue;
          for (const m of (w.currentNode as Text).data.matchAll(/\S+/g)) {
            const r = document.createRange();
            r.setStart(w.currentNode, m.index);
            r.setEnd(w.currentNode, m.index + 1);
            const b = r.getBoundingClientRect();
            const mid = (b.top + b.bottom) / 2 + scrollY;
            if (mid > last + 9) tops.push(mid);
            last = Math.max(last, mid);
          }
        }
      }
      return tops.length;
    }, width);
    await sleep(40);
    const cursorRow = () =>
      page.evaluate(() => {
        const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return Math.round((r.top + r.bottom) / 2 + scrollY);
      });
    for (const [from, to, key] of [["START", "FINISH", "j"], ["FINISH", "START", "k"]] as const) {
      await goto(page, to);
      await keys(page, "0v");
      const end = await cursorRow();
      await keys(page, "<Escape>");
      await goto(page, from);
      await keys(page, "0");
      let steps = 1;
      for (; steps < rows * 2; steps++) {
        await keys(page, "v");
        const at = await cursorRow();
        await keys(page, "<Escape>");
        if (Math.abs(at - end) < 5) break;
        await keys(page, key);
      }
      if (steps !== rows) problems.push(`${width}px ${key}: ${steps} of ${rows}`);
    }
  }
  eq(problems, []);
});

await test("0 keeps the cursor at the far left through j, k and Ctrl+d", async (page) => {
  // Rows that start further left or right than the one 0 was pressed on.
  await page.evaluate(() => {
    document.querySelector("#title")!.insertAdjacentHTML(
      "afterend",
      `<p style="margin-left:90px">ONE first</p><p>TWO second</p><p style="text-align:center">THREE third</p>
       <p style="margin-left:40px">FOUR fourth</p><p style="font-size:30px">FIVE fifth</p>`,
    );
  });
  await sleep(50);
  const word = async (move: string) => {
    await keys(page, `${move}v`);
    const at = await selected(page);
    await keys(page, "<Escape>");
    return at;
  };
  await goto(page, "first");
  eq([await word("0"), await word("j"), await word("j"), await word("j"), await word("j")], ["O", "T", "T", "F", "F"], "down");
  await keys(page, "ve");
  eq(await selected(page), "FIVE");
  await keys(page, "<Escape>0kkkkve");
  eq(await selected(page), "ONE", "up");
  await keys(page, "<Escape>0<C-d>");
  await keys(page, "vV");
  const line = await selected(page);
  await keys(page, "v<Escape>v");
  eq(await selected(page), [...line][0], "after Ctrl+d");
});

await test("superscripts stay on their line", async (page) => {
  await goto(page, "[1]");
  await keys(page, "V");
  ok(/quietly/.test(await selected(page)), await selected(page));
});

await test("hidden text is skipped", async (page) => {
  await keys(page, "yG");
  const text = await clipboard(page);
  ok(!text.includes("HIDDEN"), "hidden text was copied");
  ok(!text.includes("editable"), "editable text was copied");
  ok(text.includes("Summary\nalpha\nbeta"), "visible text is missing");
  ok(text.endsWith("The very last paragraph.\n"), "last line is missing");
});

await test("j and k keep the table column", async (page) => {
  await goto(page, "beta");
  await keys(page, "jviw");
  eq(await selected(page), "epsilon");
  await keys(page, "<Escape>jviw");
  eq(await selected(page), "theta");
  await keys(page, "<Escape>kkviw");
  eq(await selected(page), "beta");
});

await test("pre, empty lines, brackets", async (page) => {
  await goto(page, "indented");
  await keys(page, "^v$");
  eq(await selected(page), "indented (a (b) c)");
  await keys(page, "<Escape>0jjviw");
  eq(await selected(page), "after");
  await goto(page, "(b)");
  await keys(page, "<Escape>");
  await goto(page, "b)");
  await keys(page, "v2i(");
  eq(await selected(page), "a (b) c");
});

await test("quotes, accents and emoji", async (page) => {
  await goto(page, "Perch");
  await keys(page, 'yi"');
  eq(await clipboard(page), "così è");
  await goto(page, "fine.");
  await keys(page, "hhvl");
  eq(await selected(page), "👍🏽 ");
});

await test("search with n, N and ?", async (page) => {
  await goto(page, "number 15");
  await keys(page, "nviW");
  eq(await selected(page), "number");
  await keys(page, "<Escape>bv$");
  eq(await selected(page), "number 150 with some words.");
  await keys(page, "<Escape>N?hello<Enter>viw");
  eq(await selected(page), "Hello");
});

await test("Esc aborts a search and returns to where it started", async (page) => {
  const top = () => page.evaluate(() => document.scrollingElement!.scrollTop);
  await goto(page, "number 60");
  await sleep(800);
  // Put the cursor near the bottom edge, where merely revealing it would not restore the view.
  await keys(page, "5j");
  await page.mouse.move(450, 300);
  await page.mouse.wheel({ deltaY: -120 });
  await sleep(500);
  const before = await top();
  for (const [query, what] of [["number 190", "forward"], ["zzz", "no match"], ["inner row 39", "inner container"]] as const) {
    await keys(page, `/${query}`);
    await sleep(800);
    if (query !== "zzz") ok(Math.abs((await top()) - before) > 500, `${what}: no preview`);
    await keys(page, "<Escape>");
    await sleep(900);
    ok(Math.abs((await top()) - before) < 1.5, `${what}: page at ${await top()}, was ${before}`);
  }
  eq(await page.$eval("#box", (e) => e.scrollTop), 0, "inner container");
  // Aborted before the preview has finished scrolling, and by deleting the query.
  await keys(page, "/number 190<Escape>?Hello");
  await keys(page, "<Backspace>".repeat(6));
  await sleep(900);
  ok(Math.abs((await top()) - before) < 1.5, `quick abort: page at ${await top()}, was ${before}`);
  await keys(page, "0v$");
  eq(await selected(page), "Paragraph number 65 with some words.", "cursor");
  // A selection is kept as well.
  await keys(page, "<Escape>0ve/number 190<Escape>");
  eq(await selected(page), "Paragraph", "selection");
});

await test("yank also works where the page intercepts copying", async (page) => {
  await keys(page, "yw");
  eq(await page.evaluate("pageKeys"), [], "events seen by the page");
  eq(await clipboard(page), "Hello ");
  await sleep(250);
  eq(await selected(page), "", "highlight after the flash");
});

await test("keys: edit keys swallowed, unbound ones passed on", async (page) => {
  await keys(page, "xdip<Escape>m<Enter>");
  eq(await page.evaluate("pageKeys"), ["Escape", "m", "Enter"]);
});

await test("Enter opens the link under the cursor", async (page) => {
  await goto(page, "lazy");
  await keys(page, "<Enter>");
  await sleep(50);
  eq(await page.evaluate(() => location.hash), "#z", "link opened");
  await goto(page, "seven");
  await page.evaluate(() => history.replaceState(null, "", "/"));
  await keys(page, "<Enter>");
  await goto(page, "lazy");
  await keys(page, "v<Enter><Escape>");
  await sleep(50);
  eq(await page.evaluate(() => location.hash), "", "off a link, or in visual mode");
  // Off screen: must not open something the user cannot see.
  await page.evaluate(() => document.scrollingElement!.scrollTo({ top: 3000, behavior: "instant" }));
  await sleep(50);
  await keys(page, "<Enter>");
  await sleep(50);
  eq(await page.evaluate(() => location.hash), "", "cursor off screen");
  // Links that open a new tab are not caught by the popup blocker.
  await page.evaluate(() => {
    const a = document.querySelector<HTMLAnchorElement>("#wrap a")!;
    a.target = "_blank";
    a.href = "/frame";
  });
  await goto(page, "lazy");
  await sleep(600);
  const opened = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 3000 });
  await keys(page, "<Enter>");
  const tab = await (await opened).page();
  ok(tab?.url().endsWith("/frame"), "new tab");
  await tab!.close();
});

await test("typing in fields is unaffected", async (page) => {
  await page.click("#input");
  await keys(page, "hjkl v/yy");
  eq(await page.$eval("#input", (e) => (e as HTMLInputElement).value), "hjkl v/yy");
  await page.click("#area");
  await keys(page, "dGw");
  eq(await page.$eval("#area", (e) => (e as HTMLTextAreaElement).value), "dGw");
  await page.click("#edit");
  await keys(page, "<End>jj");
  eq(await page.$eval("#edit", (e) => e.textContent), "editablejj");
  await keys(page, "<Escape>");
  eq(await page.evaluate(() => document.activeElement!.tagName), "BODY");
  await goto(page, "alpha");
  await keys(page, "viw");
  eq(await selected(page), "alpha");
});

await test("clicking and dragging", async (page) => {
  const at = (text: string) =>
    page.evaluate((text) => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const i = (w.currentNode as Text).data.indexOf(text);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(w.currentNode, i);
        r.setEnd(w.currentNode, i + text.length);
        const b = r.getBoundingClientRect();
        return { left: b.left, right: b.right, y: (b.top + b.bottom) / 2 };
      }
      throw new Error("not found");
    }, text);
  const brown = await at("brown");
  await page.mouse.click(brown.right - 2, brown.y);
  await sleep(30);
  await keys(page, "v");
  eq(await selected(page), "n");
  await keys(page, "<Escape>");
  await page.mouse.move(brown.left + 1, brown.y);
  await page.mouse.down();
  await page.mouse.move(brown.right - 1, brown.y, { steps: 4 });
  await page.mouse.up();
  await sleep(30);
  await keys(page, "e");
  eq(await selected(page), "brown fox");
});

/** Samples scrollTop on every frame while `action` runs. */
async function sampleScroll(page: Page, sel: string, action: () => Promise<void>): Promise<number[]> {
  await page.evaluate((sel) => {
    const el = sel ? document.querySelector(sel)! : document.scrollingElement!;
    const w = window as unknown as { samples: number[]; stop: boolean };
    w.samples = [];
    w.stop = false;
    const f = () => {
      w.samples.push(el.scrollTop);
      if (!w.stop) requestAnimationFrame(f);
    };
    f();
  }, sel);
  await action();
  await sleep(900);
  return page.evaluate(() => {
    const w = window as unknown as { samples: number[]; stop: boolean };
    w.stop = true;
    return w.samples;
  });
}
function assertSmooth(samples: number[]): void {
  const start = samples[0]!;
  const end = samples.at(-1)!;
  const between = new Set(samples.filter((s) => s > Math.min(start, end) + 1 && s < Math.max(start, end) - 1));
  ok(Math.abs(end - start) > 20, `did not scroll: ${start} to ${end}`);
  ok(between.size >= 5, `only ${between.size} intermediate positions between ${start} and ${end}`);
}
/** Selects the character under the cursor, and tells whether it is on screen. */
async function cursorOnScreen(page: Page): Promise<boolean> {
  await keys(page, "v");
  const visible = await page.evaluate(() => {
    const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  });
  await keys(page, "<Escape>");
  return visible;
}

await test("smooth: G and gg", async (page) => {
  assertSmooth(await sampleScroll(page, "", () => keys(page, "G")));
  ok(await cursorOnScreen(page), "cursor is off screen after G");
  assertSmooth(await sampleScroll(page, "", () => keys(page, "gg")));
  eq(await page.evaluate(() => document.scrollingElement!.scrollTop), 0);
});

await test("smooth: holding j keeps the cursor visible", async (page) => {
  let hidden = 0;
  const samples = await sampleScroll(page, "", async () => {
    await keys(page, "V");
    for (let i = 0; i < 90; i++) {
      await keys(page, "j");
      if (i % 5 === 0) {
        hidden += await page.evaluate(async () => {
          // Wait until a frame was painted: only then is a lag visible.
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
          const sel = getSelection()!;
          const r = document.createRange();
          r.setStart(sel.focusNode!, Math.max(0, sel.focusOffset - 1));
          r.setEnd(sel.focusNode!, sel.focusOffset);
          const b = r.getBoundingClientRect();
          return b.bottom > innerHeight ? 1 : 0;
        });
      }
      await sleep(25);
    }
  });
  assertSmooth(samples);
  eq(hidden, 0, "times the cursor was off screen");
  const back = samples.some((s, i) => i > 0 && s < samples[i - 1]! - 1);
  ok(!back, "the page moved backwards");
});

await test("smooth: returning after scrolling away", async (page) => {
  await keys(page, "w");
  await page.mouse.move(450, 650);
  await page.mouse.wheel({ deltaY: 3000 });
  await sleep(500);
  ok((await page.evaluate(() => document.scrollingElement!.scrollTop)) > 2000, "wheel did not scroll");
  assertSmooth(await sampleScroll(page, "", () => keys(page, "w")));
  await keys(page, "viw");
  eq(await selected(page), "cursor");
});

await test("smooth: Ctrl+d, Ctrl+u, zt, zz", async (page) => {
  const down = await sampleScroll(page, "", () => keys(page, "<C-d>"));
  assertSmooth(down);
  eq(Math.round(down.at(-1)!), 350, "half a screen");
  const up = await sampleScroll(page, "", () => keys(page, "<C-u>"));
  eq(Math.round(up.at(-1)!), 0, "back to the top");
  await goto(page, "number 100");
  await sleep(800);
  assertSmooth(await sampleScroll(page, "", () => keys(page, "zt")));
  assertSmooth(await sampleScroll(page, "", () => keys(page, "zz")));
  await keys(page, "viw");
  eq(await selected(page), "number");
});

await test("smooth: inner scroll containers", async (page) => {
  await goto(page, "inner row 0");
  assertSmooth(await sampleScroll(page, "#box", () => keys(page, "20j")));
  await keys(page, "v$");
  eq(await selected(page), "inner row 20");
});

await test("H M L stay on screen", async (page) => {
  await goto(page, "number 100");
  await sleep(800);
  const tops: number[] = [];
  for (const k of "HML") {
    await keys(page, `${k}v`);
    tops.push(await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().top));
    await keys(page, "<Escape>");
    await sleep(500);
  }
  ok(tops[0]! >= 0 && tops[0]! < tops[1]! && tops[1]! < tops[2]! && tops[2]! < 700, `tops: ${tops}`);
});

await test("follows a changing page", async (page) => {
  await goto(page, "alpha");
  await page.evaluate(() => document.querySelector("#title")!.insertAdjacentHTML("afterend", "<p>brand new text</p>"));
  await sleep(100);
  await keys(page, "viw");
  eq(await selected(page), "alpha", "cursor after an insertion");
  await keys(page, "<Escape>");
  await goto(page, "brand");
  await keys(page, "viw");
  eq(await selected(page), "brand");
  await keys(page, "<Escape>");
  await goto(page, "alpha");
  await page.evaluate(() => document.querySelector("#table")!.remove());
  await sleep(100);
  await keys(page, "viw");
  ok((await selected(page)).length > 0, "cursor was lost with its node");
});

await test("the page is not modified", async (page) => {
  const snapshot = () =>
    page.evaluate(() => {
      const copy = document.documentElement.cloneNode(true) as Element;
      copy.querySelector("vim-cursor-overlay")?.remove();
      return copy.outerHTML;
    });
  const before = await snapshot();
  await keys(page, "wwvjjy3wV2jyG{{ggxxddpviw<Escape>/number<Enter>nn*#<C-d>zz");
  eq(await snapshot(), before);
  eq(await page.$$eval("vim-cursor-overlay", (e) => e.length), 1);
});

await test("works inside iframes", async (page) => {
  const frame = await (await page.waitForSelector("iframe"))!.contentFrame();
  await frame.waitForSelector("vim-cursor-overlay");
  await frame.click("#title");
  await sleep(50);
  await keys(page, "0viw");
  eq(await frame.evaluate(() => getSelection()!.toString()), "Hello");
}, "frame");

await test("blocklist applies at once and is remembered", async (page) => {
  const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes("background.js"));
  const worker = (await target.worker())!;
  // What a click on the toolbar icon does.
  const click = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      (chrome.action.onClicked as unknown as { dispatch(t: unknown): void }).dispatch(tab);
    });
  const badge = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return chrome.action.getBadgeText({ tabId: tab!.id! });
    });
  await click();
  await sleep(200);
  eq(await page.$("vim-cursor-overlay"), null, "overlay when blocked");
  eq(await badge(), "OFF");
  await keys(page, "x");
  eq(await page.evaluate("pageKeys"), ["x"], "keys reach the page");
  await page.reload();
  await sleep(300);
  eq(await page.$("vim-cursor-overlay"), null, "overlay after a reload");
  eq(await badge(), "OFF", "badge after a reload");
  await click();
  await sleep(200);
  eq(await badge(), "");
  await keys(page, "viw");
  eq(await selected(page), "Hello");
});

await browser.close();
await server.stop(true);
await rm(profile, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
