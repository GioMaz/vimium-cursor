import { TOGGLE, type StateMessage } from "./messages";

chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // Pages where extensions cannot run have nobody listening.
  chrome.tabs.sendMessage(tab.id, TOGGLE, { frameId: 0 }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message: StateMessage, sender) => {
  const tabId = sender.tab?.id;
  if (message.type !== "vim-cursor:state" || tabId === undefined) return;
  const { blocked } = message;
  void Promise.all([
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#6b7280" }),
    chrome.action.setBadgeText({ tabId, text: blocked ? "OFF" : "" }),
    chrome.action.setTitle({ tabId, title: `Vim Cursor: click to turn ${blocked ? "on" : "off"} on this site` }),
  ]).catch(() => {}); // The tab was closed meanwhile.
});
