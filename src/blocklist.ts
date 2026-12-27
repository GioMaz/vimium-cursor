/** Sites are stored one per key in chrome.storage.sync, which avoids its per-item size limit. */
const PREFIX = "blocked:";

/** The site shown in the address bar, also from inside an iframe. */
export function currentSite(): string {
  const { ancestorOrigins } = location;
  const top = ancestorOrigins.length ? ancestorOrigins[ancestorOrigins.length - 1]! : location.href;
  try {
    const url = new URL(top);
    return url.hostname || url.protocol;
  } catch {
    return location.protocol;
  }
}

export async function isBlocked(site: string): Promise<boolean> {
  const key = PREFIX + site;
  return (await chrome.storage.sync.get(key))[key] === true;
}

export async function setBlocked(site: string, blocked: boolean): Promise<void> {
  if (blocked) await chrome.storage.sync.set({ [PREFIX + site]: true });
  else await chrome.storage.sync.remove(PREFIX + site);
}

export function onBlockedChange(site: string, listener: (blocked: boolean) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[PREFIX + site];
    if (area === "sync" && change) listener(change.newValue === true);
  });
}
