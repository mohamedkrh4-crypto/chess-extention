// Chess Practice Coach v4 - background service worker.
// Keeps one offscreen document alive; it hosts the Stockfish workers.
let creating = null;

async function ensureOffscreen() {
  const url = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
    if (ctx.length) return;
  }
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["WORKERS"],
      justification: "Run the bundled Stockfish chess engines in Web Workers"
    }).catch(e => { if (!/Only a single offscreen/i.test(String(e))) throw e; })
      .finally(() => { creating = null; });
  }
  await creating;
}

// Clicking the extension icon hides the panel completely or brings it back.
if (chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener(tab => {
    if (!tab || !tab.id) return;
    try {
      chrome.tabs.sendMessage(tab.id, { type: "cpc-toggle-panel" }, () => { void chrome.runtime.lastError; });
    } catch (_) {}
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, send) => {
  if (msg && msg.type === "ensure-engine") {
    ensureOffscreen().then(() => send({ ok: true })).catch(e => send({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  return false;
});
