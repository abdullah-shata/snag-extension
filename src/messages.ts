import type { ContestGuardStatus } from "./contest-guard";
import type { ScrapedProblem } from "./scraper";

export type ScrapePageResponse =
  | {
      ok: true;
      problem: ScrapedProblem;
      contestGuard: ContestGuardStatus;
    }
  | {
      ok: false;
      code: string;
      error: string;
      contestGuard?: ContestGuardStatus;
    };

export type ExtensionMessage =
  | { type: "SNAG_SCRAPE_PAGE" }
  | { type: "SNAG_GET_ACTIVE_PROBLEM" };
