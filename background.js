const api = typeof browser !== "undefined" ? browser : chrome;

const RESTRICTED_PREFIXES = [
  "safari-",
  "about:",
  "chrome:",
  "chrome-extension:",
  "devtools:",
  "edge:",
  "brave:",
  "view-source:",
  "https://chromewebstore.google.com/",
  "https://chrome.google.com/webstore"
];

function isRestrictedUrl(url) {
  if (!url) return false;
  return RESTRICTED_PREFIXES.some((prefix) => url.startsWith(prefix));
}

async function toggleReaderOnTab(tab) {
  if (!tab || !tab.id) return;

  // Ignore restricted browser pages
  if (isRestrictedUrl(tab.url)) {
    return;
  }

  try {
    // Inject reader.js; it self-guards and toggles on every invocation
    await api.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["reader.js"]
    });
  } catch (err) {
    console.error("[FullPage Reader] Failed to toggle reader view:", err);
  }
}

api.action.onClicked.addListener((tab) => {
  toggleReaderOnTab(tab);
});
