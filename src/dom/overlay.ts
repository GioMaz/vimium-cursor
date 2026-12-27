import type { Box } from "./layout";

const CSS = `
  .cursor {
    position: fixed; left: 0; top: 0; display: none; box-sizing: border-box;
    background: rgba(255, 145, 0, .5); outline: 1px solid rgba(200, 95, 0, .95); border-radius: 1px;
  }
  .status {
    position: fixed; left: 8px; bottom: 8px; display: none; max-width: 60vw;
    padding: 4px 9px; border-radius: 5px; background: #1f2937; color: #f9fafb;
    font: 13px/1.4 ui-monospace, monospace; white-space: pre; overflow: hidden; text-overflow: ellipsis;
    box-shadow: 0 1px 6px rgba(0, 0, 0, .4);
  }
`;

/** The only thing added to the page: one element whose content sits in a closed shadow root. */
export class Overlay {
  private host = document.createElement("vim-cursor-overlay");
  private cursor = document.createElement("div");
  private status = document.createElement("div");

  constructor() {
    this.host.style.cssText =
      "all: initial !important; position: fixed !important; left: 0 !important; top: 0 !important;" +
      "width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important;";
    this.host.setAttribute("aria-hidden", "true");
    const root = this.host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    this.cursor.className = "cursor";
    this.status.className = "status";
    root.append(this.cursor, this.status);
  }

  owns(node: Node): boolean {
    return node === this.host;
  }

  attach(): void {
    if (!this.host.isConnected) document.documentElement.append(this.host);
  }

  detach(): void {
    this.host.remove();
  }

  showCursor(box: Box | null): void {
    const { style } = this.cursor;
    if (!box) {
      style.display = "none";
      return;
    }
    const height = box.bottom - box.top;
    // An empty line has no width: show a typical character cell.
    const width = Math.max(box.right - box.left, height * 0.3, 3);
    style.display = "block";
    style.transform = `translate(${box.left}px, ${box.top}px)`;
    style.width = `${width}px`;
    style.height = `${height}px`;
  }

  showStatus(text: string): void {
    this.status.textContent = text;
    this.status.style.display = text ? "block" : "none";
  }
}
