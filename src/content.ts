import { detectActiveContest } from "./contest-guard";
import type { ExtensionMessage, ScrapePageResponse } from "./messages";
import { ScraperError, scrapeProblemFromDocument } from "./scraper";

chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response: ScrapePageResponse) => void,
  ) => {
    if (message.type !== "SNAG_SCRAPE_PAGE") {
      return false;
    }

    const contestGuard = detectActiveContest(document, window.location.href);

    try {
      const problem = scrapeProblemFromDocument(document, window.location.href);
      sendResponse({
        ok: true,
        problem,
        contestGuard,
      });
    } catch (err) {
      if (err instanceof ScraperError) {
        sendResponse({
          ok: false,
          code: err.code,
          error: err.message,
          contestGuard,
        });
      } else {
        sendResponse({
          ok: false,
          code: "SCRAPE_ERROR",
          error: err instanceof Error ? err.message : "Failed to scrape problem.",
          contestGuard,
        });
      }
    }

    return false;
  },
);
