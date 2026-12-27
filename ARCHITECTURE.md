# Snag Extension Architecture

## Scope

Public Chrome Extension (Manifest V3) for **Snag** — *"Catch the edge case before the judge does."* Practice and upsolving only.

This document covers client architecture, privacy boundaries, UI behavior, and the public backend API contract. Internal backend database schemas and operational secrets live exclusively in the private `snag-backend` repository.

## Repository Layout

```text
snag-extension/
  ARCHITECTURE.md
  README.md
  LICENSE
  package.json
  tsconfig.json
  manifest.json
  .gitignore
  assets/
    icons/
      icon-16.png
      icon-48.png
      icon-128.png
  src/
    background.ts
    content.ts
    contest-guard.ts
    scraper.ts
    sidepanel/
      index.html
      index.ts
      styles.css
    api/
      client.ts
      types.ts
    cache/
      local.ts
  test/
    cache.test.ts
    scraper.test.ts
    modes.test.ts
```

## Public Repository Hygiene & Manifest V3 Compliance

- **Zero secrets:** Contains no AI API keys, backend salts, or admin tokens. Only public config (backend HTTPS base URL and extension version constant).
- **Minimal permissions:** `sidePanel`, `storage`, `activeTab`.
- **Restricted `host_permissions`:** `[https://codeforces.com/](https://codeforces.com/)*` and the Snag backend HTTPS origin only.
- **MV3 execution rules:** No `eval()`, no `new Function()`, no remote script loading.
- **Safe rendering:** All scraped Codeforces text, server responses, and failure inputs/outputs are rendered strictly with `textContent` / safe DOM builders (never `innerHTML`).

## Core Client Modules

- **`scraper.ts`:** Extracts canonical problem ID (`cf_<contestId>_<INDEX>`), title, statement/constraints (safely handling MathJax nodes), official sample input/output pairs, and judge-type cues (`FLOAT_EPS` tolerance text, `"print any"` / multiple-answer `SPECIAL` cues, `INTERACTIVE` markers). Enforces UTF-8 size caps (`<= 16 KB` statement, `<= 16 KB` samples) before sending requests.
- **`contest-guard.ts`:** Client-side UX/policy safeguard (explicitly **not** a hard security boundary; the backend enforces its own live-contest check). Detects active running contests and disables execution with a clear **Practice / Upsolving Only** banner.
- **`cache/local.ts` (L1 Cache):** Uses `chrome.storage.local` to store:
  - Generated random `clientId` UUID (`X-Snag-Client-Id` / body `clientId`)
  - Draft user code per problem
  - L1 artifact metadata (`problemId`, `promptVersion`, `expiresAt`)
  - User preferences (language, theme defaults)
  - Optional user-supplied BYOK Gemini API key
- **`api/client.ts`:** Single typed HTTP client communicating with the backend over HTTPS with bounded timeouts and jittered exponential backoff polling for `202` and verification status responses.
- **`background.ts`:** Opens/manages `chrome.sidePanel` and coordinates message passing between `content.ts` and the Side Panel.

## Public Backend API Contract

1. **`GET /v1/problems/:id/artifact`**
   - Fast lookup. Returns `200` (`READY`), `202` (`GENERATING` + `retryAfterMs`), `404` (`NOT_CACHED`), `422` (`UNSUPPORTED`), `423` (`NEEDS_REVIEW`), or `503` (`GENERATION_COOLDOWN`).
2. **`POST /v1/problems/:id/artifact/resolve`**
   - Called only on `404 NOT_CACHED`. Sends `{ title, statement, samples, judgeHints?, clientId? }`.
   - If the backend returns `403 VERIFICATION_REQUIRED` with `challengeUrl`, trigger the hosted verification flow below (no `externally_connectable` extension ID coupling).
   - Optional `X-Snag-BYOK-Key` header is sent only if the user explicitly opts in or exhausts server daily new-problem quota.
3. **`GET /verify?state=<nonce>` & `GET /v1/verify/status?state=<nonce>`**
   - Extension generates a random `state` nonce (`crypto.randomUUID()`), opens `challengeUrl` in a new tab, and polls `GET /v1/verify/status?state=<nonce>` until `{ status: 'READY', verificationToken }`.
   - `verificationToken` is kept strictly in memory (never written to `chrome.storage.local`), attached as `X-Snag-Verification` on the retry call to `resolve`, and cleared immediately afterward.
4. **`POST /v1/runs`**
   - Sends `{ problemId, mode: 'CORRECTNESS' | 'STRESS', lang: 'cpp20' | 'python3', source, clientId? }` (`source <= 32 KB`).
   - Returns per-category verdicts (`PASSED | FAILED | TLE | RE | CE`) and, on failure, `{ failedCategory, seed, input, actualOutput, expectedOutput, verdict }`.
5. **`POST /v1/problems/:id/reports`**
   - Sends `{ reason: 'WRONG_EXPECTED' | 'BAD_CONSTRAINTS' | 'TLE_BRUTE' }`.

## Side Panel UI Specification

- **Palette:** Background `#0B0F19`, cards `#111827`, borders `#1F2937`, amber accent `#F59E0B`, passed `#10B981`, snag caught `#EF4444`, running `#3B82F6`, locked `#64748B`.
- **Fonts:** Clean system UI font + monospace editor (`ui-monospace` / `JetBrains Mono`).
- **Four focused sections:**
  1. **Header:** Snag branding, problem badge (`CF 2040C · Exact`), cache status badge (`Cached · Instant` / `New`), and Settings icon (optional BYOK key).
  2. **Code Editor:** Language selector (`C++ 20` / `Python 3`), monospace code input, primary `Run Snag` button, and subtle quota indicator.
  3. **Live Checklist:** `Samples Check`, `ALL_MIN`, `MAX_VALUES_SMALL_N`, `ALTERNATING_MIN_MAX`, `BOUNDARY_SPECIAL`, `RANDOM_MID`, and `MAX_N_STRESS`.
  4. **Failure Card (no spoilers):** Shows **only** Failed Category, Seed, Copyable Input, Your Output, and Expected Output (or `TLE` / `RE` / `CE`). Never displays buggy line numbers or rewritten user code. Includes `Copy Input`, `Re-run after fix`, and `Report bad expected output`.

## Privacy Disclosure (for README & Store Listing)

- **Leaves the browser:** Problem ID/title/statement/samples (on cache miss only), user code (on `Run Snag`), random `clientId` UUID, optional user-entered BYOK key over HTTPS pass-through (only when enabled), and report reason.
- **Stays local:** Code drafts, L1 cache metadata, preferences, and optional BYOK key in `chrome.storage.local`.

## Phase Boundary

Ready for Phase 3 extension implementation after `snag-backend` core implementation passes its Phase 2 test suite.