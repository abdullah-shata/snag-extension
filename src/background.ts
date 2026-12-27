import type { ExtensionMessage, ScrapePageResponse } from "./messages";

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

// Ensure action click opens the side panel immediately even after service worker restart
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response: ScrapePageResponse) => void,
  ) => {
    if (message.type !== "SNAG_GET_ACTIVE_PROBLEM") {
      return false;
    }

    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        });

        if (!tab?.id || !tab.url) {
          sendResponse({
            ok: false,
            code: "NO_ACTIVE_TAB",
            error: "No active tab found.",
          });
          return;
        }

        let isCodeforces = false;
        try {
          const parsed = new URL(tab.url);
          isCodeforces =
            parsed.hostname === "codeforces.com" ||
            parsed.hostname === "www.codeforces.com";
        } catch {
          isCodeforces = false;
        }

        if (!isCodeforces) {
          sendResponse({
            ok: false,
            code: "NOT_CODEFORCES",
            error: "Open a Codeforces problem page to use Snag.",
          });
          return;
        }

        const response = (await chrome.tabs.sendMessage(tab.id, {
          type: "SNAG_SCRAPE_PAGE",
        } satisfies ExtensionMessage)) as ScrapePageResponse | undefined;

        if (!response) {
          sendResponse({
            ok: false,
            code: "NO_CONTENT_SCRIPT",
            error: "Reload the Codeforces tab to connect Snag.",
          });
          return;
        }

        sendResponse(response);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to inspect tab.";
        sendResponse({
          ok: false,
          code: "TAB_ERROR",
          error: msg,
        });
      }
    })();

    return true;
  },
);
