# Vim Cursor

A Chrome extension that puts a vim cursor on every page, to move around, select and copy text from the keyboard. It has normal and visual mode only: there is no insert mode, and pages are never modified.

## Install

Requires [Bun](https://bun.sh).

```sh
bun install
bun run build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `dist/` folder. Reload tabs that were already open. To use it on local files, enable **Allow access to file URLs** in the extension's details.

## Use

The cursor is active on every site. Click the toolbar icon to turn it off (or on again) for the current site; the icon then shows `OFF`, and the choice is remembered.

| Keys | Action |
|---|---|
| `h j k l`, `gj gk` | Left, down, up, right |
| `w b e ge`, `W B E gE` | By word |
| `0 ^ $ g_` | Within the line |
| `gg G`, `{count}G` | Start, end, or a given line of the page |
| `f F t T`, `;` `,` | To a character on the line, and repeat |
| `/ ?`, `n N`, `* #` | Search (plain text, smartcase) |
| `{ }`, `%` | By paragraph, to the matching bracket |
| `H M L` | Top, middle, bottom of the screen |
| `Ctrl+d` `Ctrl+u` | Half a screen down or up |
| `zt zz zb` | Scroll the cursor to the top, middle or bottom |
| `Enter` | Open the link under the cursor |
| `v V` | Visual mode, by character or by line |
| `o`, `Esc` | In visual mode: swap ends, leave |
| `y`, `Y` | In visual mode: copy the selection, or its whole lines |
| `yy`, `y{motion}`, `yi(` … | Copy from normal mode |
| `i` / `a` + `w W p " ' \` ( [ { < b B` | Text objects, in visual mode and after `y` |

Most commands take a count, such as `3w`.

- A line is a line as you see it, so a wrapped paragraph has several. Copying several lines of a paragraph does not add line breaks where it wraps.
- While you type in a text field, keys work as usual. `Esc` leaves the field.
- Vim's edit keys (`i a o d c x p r s u` …) do nothing. They are still kept from the page, so that an old habit cannot delete an email. Other keys reach the page.
- Click to move the cursor. Select with the mouse to enter visual mode.

## Limitations

- Chrome does not allow extensions on `chrome://` pages, the Web Store or the built-in PDF viewer.
- Text drawn on a canvas (Google Docs), inside shadow DOM, or in editable areas cannot be reached.
- A selection cannot span several iframes. Click inside an iframe to work in it.
- On text that a page marks as not selectable, copying works but the highlight may not show.
- Vimium uses many of the same keys: turn one of the two off on a given site.

## Development

```sh
bun run typecheck
bun test test        # vim logic
bun run test:e2e     # builds, then drives the installed Chrome (CHROME=/path to override)
bun e2e/run.ts table # only the end-to-end tests whose name contains "table"
```

`src/vim/` holds the vim logic, which works on a plain string. `src/dom/` maps the page to that string, finds the visual lines, scrolls and draws. `src/content.ts` connects the two.
