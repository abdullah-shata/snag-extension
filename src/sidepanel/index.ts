import { ApiError, SnagApiClient } from "../api/client";
import type {
  CaseVerdict,
  ChecklistCategory,
  RunFailedResponse,
  RunMode,
} from "../api/types";
import { LocalCache, type SupportedLanguage } from "../cache/local";
import { EXTENSION_VERSION, PROMPT_VERSION } from "../config";
import type { ExtensionMessage, ScrapePageResponse } from "../messages";
import type { ScrapedProblem } from "../scraper";

interface ChecklistDef {
  category: Exclude<ChecklistCategory, "MAX_N_STRESS">;
  label: string;
}

const CORRECTNESS_ITEMS: readonly ChecklistDef[] = [
  { category: "SAMPLES", label: "Samples Gate (Verified)" },
  { category: "ALL_MIN", label: "ALL_MIN" },
  { category: "MAX_VALUES_SMALL_N", label: "MAX_VALUES_SMALL_N" },
  { category: "ALTERNATING_MIN_MAX", label: "ALTERNATING_MIN_MAX" },
  { category: "BOUNDARY_SPECIAL", label: "BOUNDARY_SPECIAL" },
  { category: "RANDOM_MID", label: "RANDOM_MID" },
];

type PillState =
  | "IDLE"
  | "RUNNING"
  | "PASSED"
  | "FAILED"
  | "WA"
  | "TLE"
  | "RE"
  | "CE"
  | "DISABLED";

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

const els = {
  problemBadge: requireEl<HTMLSpanElement>("problem-badge"),
  cacheBadge: requireEl<HTMLSpanElement>("cache-badge"),
  refreshBtn: requireEl<HTMLButtonElement>("refresh-btn"),
  settingsBtn: requireEl<HTMLButtonElement>("settings-btn"),
  statusBanner: requireEl<HTMLDivElement>("status-banner"),
  langSelect: requireEl<HTMLSelectElement>("lang-select"),
  quotaLabel: requireEl<HTMLSpanElement>("quota-label"),
  runBtn: requireEl<HTMLButtonElement>("run-btn"),
  codeEditor: requireEl<HTMLTextAreaElement>("code-editor"),
  batchStatus: requireEl<HTMLSpanElement>("batch-status"),
  checklistList: requireEl<HTMLUListElement>("checklist-list"),
  stressStatus: requireEl<HTMLSpanElement>("stress-status"),
  stressBtn: requireEl<HTMLButtonElement>("stress-btn"),
  failureCard: requireEl<HTMLElement>("failure-card"),
  failureVerdict: requireEl<HTMLSpanElement>("failure-verdict"),
  failureCategory: requireEl<HTMLSpanElement>("failure-category"),
  failureSeed: requireEl<HTMLSpanElement>("failure-seed"),
  copyInputBtn: requireEl<HTMLButtonElement>("copy-input-btn"),
  failureInput: requireEl<HTMLPreElement>("failure-input"),
  failureActual: requireEl<HTMLPreElement>("failure-actual"),
  failureExpected: requireEl<HTMLPreElement>("failure-expected"),
  rerunBtn: requireEl<HTMLButtonElement>("rerun-btn"),
  reportBtn: requireEl<HTMLButtonElement>("report-btn"),
  settingsModal: requireEl<HTMLDivElement>("settings-modal"),
  closeSettingsBtn: requireEl<HTMLButtonElement>("close-settings-btn"),
  settingsByokInput: requireEl<HTMLInputElement>("settings-byok-input"),
  saveByokBtn: requireEl<HTMLButtonElement>("save-byok-btn"),
  clearByokBtn: requireEl<HTMLButtonElement>("clear-byok-btn"),
  byokStatus: requireEl<HTMLSpanElement>("byok-status"),
  settingsClientId: requireEl<HTMLSpanElement>("settings-client-id"),
  settingsVersion: requireEl<HTMLSpanElement>("settings-version"),
};

const cache = new LocalCache();
const api = new SnagApiClient();

let clientId = "";
let activeProblem: ScrapedProblem | null = null;
let isContestLocked = false;
let isRunning = false;
let artifactReady = false;
let activePollAbort: AbortController | null = null;

const checklistPills = new Map<string, HTMLSpanElement>();

function abortPendingPoll(): void {
  if (activePollAbort) {
    activePollAbort.abort();
    activePollAbort = null;
  }
}

function buildChecklistDom(): void {
  els.checklistList.replaceChildren();
  checklistPills.clear();

  for (const item of CORRECTNESS_ITEMS) {
    const li = document.createElement("li");
    li.className = "checklist-item";

    const nameSpan = document.createElement("span");
    nameSpan.className = "checklist-name";
    nameSpan.textContent = item.label;

    const statusSpan = document.createElement("span");
    statusSpan.className = "status-pill status-idle";
    statusSpan.textContent = "Idle";

    li.append(nameSpan, statusSpan);
    els.checklistList.appendChild(li);
    checklistPills.set(item.category, statusSpan);
  }
}

function setPillState(pill: HTMLSpanElement, state: PillState): void {
  pill.className = "status-pill";
  switch (state) {
    case "IDLE":
      pill.classList.add("status-idle");
      pill.textContent = "Idle";
      break;
    case "RUNNING":
      pill.classList.add("status-running");
      pill.textContent = "Running";
      break;
    case "PASSED":
      pill.classList.add("status-pass");
      pill.textContent = "PASSED";
      break;
    case "FAILED":
    case "WA":
    case "TLE":
    case "RE":
    case "CE":
      pill.classList.add("status-fail");
      pill.textContent = state;
      break;
    case "DISABLED":
      pill.classList.add("status-disabled");
      pill.textContent = "Locked";
      break;
  }
}

function setBanner(message: string | null, isError = false): void {
  if (!message) {
    els.statusBanner.classList.add("hidden");
    els.statusBanner.classList.remove("banner-error");
    els.statusBanner.textContent = "";
    return;
  }
  els.statusBanner.textContent = message;
  els.statusBanner.classList.remove("hidden");
  els.statusBanner.classList.toggle("banner-error", isError);
}

function setCacheBadge(
  text: string,
  tone: "muted" | "pass" | "accent" | "running" | "fail",
): void {
  els.cacheBadge.className = `badge badge-${tone}`;
  els.cacheBadge.textContent = text;
}

function updateActionButtons(): void {
  const disabled = isRunning || isContestLocked || activeProblem === null;
  els.runBtn.disabled = disabled;
  els.stressBtn.disabled = disabled;
  els.rerunBtn.disabled = disabled;
}

function formatProblemBadge(problem: ScrapedProblem): string {
  const match = problem.problemId.match(/^cf_(\d+)_([A-Z0-9]+)$/i);
  const shortId = match ? `CF ${match[1]}${match[2]}` : problem.problemId;
  if (problem.judgeHints?.interactive) return `${shortId} · Interactive`;
  if (problem.judgeHints?.special) return `${shortId} · Special`;
  if (problem.judgeHints?.floatEps) {
    return `${shortId} · Float ${problem.judgeHints.floatEps}`;
  }
  return `${shortId} · Exact`;
}

function formatCooldownMessage(reason?: string): string {
  switch (reason) {
    case "AI_QUOTA_REACHED":
      return "Daily shared AI quota reached. Add your own Gemini key in Settings or try tomorrow.";
    case "GENERATOR_UNAVAILABLE":
      return "Generator service is temporarily unavailable. Try again shortly.";
    case "GENERATION_FAILED":
      return "Could not verify a brute-force reference for this problem yet.";
    default:
      return "Generation cooldown active. Please retry shortly.";
  }
}

function formatApiError(err: ApiError): string {
  const body = (err.body ?? {}) as Record<string, unknown>;
  if (err.status === 403 && body.status === "CONTEST_ACTIVE") {
    return "Live contest detected — Practice / Upsolving only.";
  }
  if (err.status === 404) {
    return "Problem test suite is not ready yet. Click Run Snag again.";
  }
  if (err.status === 413) {
    return "Code or problem statement exceeds the allowed size limit.";
  }
  if (err.status === 429) {
    return "Daily limit reached. Try again tomorrow or add a BYOK key in Settings.";
  }
  if (err.status === 503) {
    return "Service temporarily unavailable. Please retry shortly.";
  }
  return err.message;
}

function hideFailureCard(): void {
  els.failureCard.classList.add("hidden");
}

function showFailureCard(res: RunFailedResponse): void {
  els.failureVerdict.textContent = res.verdict;
  els.failureCategory.textContent = String(res.failedCategory);
  els.failureSeed.textContent = String(res.seed);
  els.failureInput.textContent = res.input;
  els.failureActual.textContent =
    res.actualOutput || (res.verdict !== "FAILED" ? res.verdict : "");
  els.failureExpected.textContent = res.expectedOutput || "—";
  els.reportBtn.disabled = false;
  els.reportBtn.textContent = "Report bad expected output";
  els.failureCard.classList.remove("hidden");
}

function resetChecklist(): void {
  for (const pill of checklistPills.values()) {
    setPillState(pill, isContestLocked ? "DISABLED" : "IDLE");
  }
  setPillState(els.stressStatus, isContestLocked ? "DISABLED" : "IDLE");
  els.batchStatus.textContent = isContestLocked ? "Locked" : "Idle";
}

async function updateByokStatus(): Promise<void> {
  const saved = await cache.getByokKey();
  els.byokStatus.textContent = saved
    ? "Personal Gemini key saved (hidden)"
    : "Using shared daily quota";
}

async function checkArtifactStatus(problem: ScrapedProblem): Promise<void> {
  artifactReady = false;
  setCacheBadge("Checking...", "running");

  try {
    const l1 = await cache.getArtifactMeta(problem.problemId, PROMPT_VERSION);
    if (l1) {
      setCacheBadge("Cached", "pass");
    }

    const res = await api.getArtifact(problem.problemId);
    switch (res.status) {
      case "READY":
        artifactReady = true;
        setCacheBadge("Cached", "pass");
        if (typeof res.quotaRemaining === "number") {
          els.quotaLabel.textContent = `Quota: ${res.quotaRemaining}`;
        }
        await cache.setArtifactMeta({
          problemId: problem.problemId,
          promptVersion: res.promptVersion ?? PROMPT_VERSION,
          expiresAt: res.expiresAt ?? Date.now() + 24 * 60 * 60 * 1000,
        });
        break;
      case "NOT_CACHED":
        setCacheBadge("New", "accent");
        break;
      case "GENERATING":
        setCacheBadge("Generating...", "running");
        break;
      case "UNSUPPORTED":
        setCacheBadge("Unsupported", "fail");
        setBanner(res.reason ?? "This problem is currently unsupported.", true);
        break;
      case "NEEDS_REVIEW":
        setCacheBadge("Needs Review", "fail");
        setBanner(res.reason ?? "Problem artifact requires review.", true);
        break;
      case "GENERATION_COOLDOWN":
        setCacheBadge("Cooldown", "accent");
        setBanner(formatCooldownMessage(res.reason));
        break;
    }
  } catch (err) {
    setCacheBadge("Offline", "muted");
    if (err instanceof ApiError) {
      setBanner(formatApiError(err), true);
    }
  }
}

async function handleResolveResult(
  problem: ScrapedProblem,
  resolved: Awaited<ReturnType<SnagApiClient["resolveArtifact"]>>,
  signal: AbortSignal,
): Promise<boolean> {
  if (resolved.status === "GENERATING") {
    setCacheBadge("Generating...", "running");
    const polled = await api.pollArtifact(problem.problemId, { signal });
    if (polled.status === "READY") {
      artifactReady = true;
      setCacheBadge("Cached", "pass");
      return true;
    }
    setCacheBadge(polled.status, "fail");
    setBanner(`Artifact unavailable (${polled.status}).`, true);
    return false;
  }

  if (resolved.status === "READY") {
    artifactReady = true;
    setCacheBadge("Cached", "pass");
    await cache.setArtifactMeta({
      problemId: problem.problemId,
      promptVersion: resolved.promptVersion ?? PROMPT_VERSION,
      expiresAt: resolved.expiresAt ?? Date.now() + 24 * 60 * 60 * 1000,
    });
    return true;
  }

  if (resolved.status === "GENERATION_COOLDOWN") {
    setCacheBadge(
      resolved.reason === "AI_QUOTA_REACHED" ? "Quota" : "Cooldown",
      "accent",
    );
    setBanner(formatCooldownMessage(resolved.reason), true);
    return false;
  }

  if (resolved.status === "FORBIDDEN") {
    const code =
      typeof resolved.payload.error === "string"
        ? resolved.payload.error
        : typeof resolved.payload.code === "string"
          ? resolved.payload.code
          : undefined;
    if (
      code === "CONTEST_ACTIVE" ||
      resolved.payload.status === "CONTEST_ACTIVE"
    ) {
      isContestLocked = true;
      setCacheBadge("Locked", "muted");
      setBanner("Live contest detected — Practice / Upsolving only.");
      return false;
    }
    setCacheBadge("Blocked", "fail");
    setBanner(
      resolved.payload.message ??
        code ??
        "Verification failed. Please retry.",
      true,
    );
    return false;
  }

  setCacheBadge(resolved.status, "fail");
  setBanner(
    resolved.reason ?? `Artifact status: ${resolved.status}`,
    true,
  );
  return false;
}

async function ensureArtifactReady(problem: ScrapedProblem): Promise<boolean> {
  if (artifactReady) return true;

  abortPendingPoll();
  const pollAbort = new AbortController();
  activePollAbort = pollAbort;

  try {
    const byokKey = await cache.getByokKey();
    const baseHeaders: Record<string, string> = byokKey
      ? { "X-Snag-BYOK-Key": byokKey }
      : {};

    setCacheBadge("Resolving...", "running");
    const resolvePayload = {
      title: problem.title,
      statement: problem.statement,
      samples: problem.samples,
      ...(problem.judgeHints ? { judgeHints: problem.judgeHints } : {}),
      clientId,
    };

    const resolved = await api.resolveArtifact(
      problem.problemId,
      resolvePayload,
      baseHeaders,
    );

    if (resolved.status !== "FORBIDDEN") {
      return await handleResolveResult(problem, resolved, pollAbort.signal);
    }

    const code =
      typeof resolved.payload.error === "string"
        ? resolved.payload.error
        : typeof resolved.payload.code === "string"
          ? resolved.payload.code
          : undefined;

    if (
      code === "CONTEST_ACTIVE" ||
      resolved.payload.status === "CONTEST_ACTIVE"
    ) {
      isContestLocked = true;
      setCacheBadge("Locked", "muted");
      setBanner("Live contest detected — Practice / Upsolving only.");
      return false;
    }

    const challengeUrl = resolved.payload.challengeUrl;
    if (byokKey || !challengeUrl || !api.isSafeChallengeUrl(challengeUrl)) {
      return await handleResolveResult(problem, resolved, pollAbort.signal);
    }

    // Generate single-use state nonce and open verification tab.
    const state = crypto.randomUUID();
    const targetUrl = new URL(challengeUrl);
    targetUrl.searchParams.set("state", state);

    setCacheBadge("Verifying...", "running");
    setBanner("Complete the quick human check in the new tab, then return here.");
    await chrome.tabs.create({ url: targetUrl.toString() });

    const handoff = await api.pollVerifyStatus(state, {
      signal: pollAbort.signal,
    });
    if (handoff.status !== "READY" || pollAbort.signal.aborted) {
      setCacheBadge("Timeout", "accent");
      setBanner("Verification timed out. Click Run Snag to try again.", true);
      return false;
    }

    // Keep verification token strictly in memory and clear immediately after use.
    let token: string | null = handoff.verificationToken;
    try {
      setCacheBadge("Resolving...", "running");
      setBanner(null);
      const retryResolved = await api.resolveArtifact(
        problem.problemId,
        resolvePayload,
        {
          ...baseHeaders,
          "X-Snag-Verification": token,
        },
      );
      return await handleResolveResult(
        problem,
        retryResolved,
        pollAbort.signal,
      );
    } finally {
      token = null;
    }
  } finally {
    if (activePollAbort === pollAbort) {
      activePollAbort = null;
    }
  }
}

async function executeRun(mode: RunMode): Promise<void> {
  if (!activeProblem || isContestLocked || isRunning) return;

  const source = els.codeEditor.value;
  if (!source.trim()) {
    setBanner("Paste your solution code before running.", true);
    return;
  }

  isRunning = true;
  updateActionButtons();
  setBanner(null);
  hideFailureCard();

  if (mode === "CORRECTNESS") {
    els.batchStatus.textContent = "Running batch...";
    for (const pill of checklistPills.values()) {
      setPillState(pill, "RUNNING");
    }
  } else {
    setPillState(els.stressStatus, "RUNNING");
  }

  try {
    const ready = await ensureArtifactReady(activeProblem);
    if (!ready) {
      if (mode === "CORRECTNESS") {
        resetChecklist();
      } else {
        setPillState(els.stressStatus, isContestLocked ? "DISABLED" : "IDLE");
      }
      return;
    }

    const lang = els.langSelect.value as SupportedLanguage;
    const res = await api.runSolution({
      problemId: activeProblem.problemId,
      mode,
      lang,
      source,
      clientId,
    });

    if (typeof res.quotaRemaining === "number") {
      els.quotaLabel.textContent = `Quota: ${res.quotaRemaining}`;
    }

    if (res.verdict === "PASSED") {
      if (mode === "CORRECTNESS") {
        els.batchStatus.textContent =
          typeof res.caseCount === "number"
            ? `All Passed (${res.caseCount})`
            : "All Passed";
        const caseMap = new Map<string, CaseVerdict>(
          res.cases.map((c) => [c.category, c.verdict]),
        );
        for (const item of CORRECTNESS_ITEMS) {
          const pill = checklistPills.get(item.category);
          if (!pill) continue;
          const v = caseMap.get(item.category) ?? "PASSED";
          setPillState(pill, v);
        }
      } else {
        setPillState(els.stressStatus, "PASSED");
      }
      return;
    }

    if (mode === "CORRECTNESS") {
      els.batchStatus.textContent = `Snag: ${res.verdict}`;
      const caseMap = new Map<string, CaseVerdict>(
        (res.cases ?? []).map((c) => [c.category, c.verdict]),
      );
      for (const item of CORRECTNESS_ITEMS) {
        const pill = checklistPills.get(item.category);
        if (!pill) continue;
        if (item.category === res.failedCategory) {
          setPillState(pill, res.verdict);
        } else {
          setPillState(pill, caseMap.get(item.category) ?? "IDLE");
        }
      }
    } else {
      setPillState(els.stressStatus, res.verdict);
    }

    showFailureCard(res);
  } catch (err) {
    if (mode === "CORRECTNESS") {
      resetChecklist();
    } else {
      setPillState(els.stressStatus, isContestLocked ? "DISABLED" : "IDLE");
    }
    if (err instanceof ApiError) {
      const body = (err.body ?? {}) as Record<string, unknown>;
      if (err.status === 403 && body.status === "CONTEST_ACTIVE") {
        isContestLocked = true;
        setCacheBadge("Locked", "muted");
        resetChecklist();
      }
      setBanner(formatApiError(err), true);
    } else {
      const msg =
        err instanceof Error ? err.message : "Failed to execute run request.";
      setBanner(msg, true);
    }
  } finally {
    isRunning = false;
    updateActionButtons();
  }
}

async function refreshActiveProblem(): Promise<void> {
  abortPendingPoll();
  setBanner(null);
  hideFailureCard();

  try {
    const response = (await chrome.runtime.sendMessage({
      type: "SNAG_GET_ACTIVE_PROBLEM",
    } satisfies ExtensionMessage)) as ScrapePageResponse | undefined;

    if (!response) {
      activeProblem = null;
      isContestLocked = false;
      els.problemBadge.textContent = "No response";
      setCacheBadge("—", "muted");
      setBanner("Could not connect to extension background.", true);
      resetChecklist();
      updateActionButtons();
      return;
    }

    isContestLocked = Boolean(response.contestGuard?.isActiveContest);

    if (!response.ok) {
      activeProblem = null;
      els.problemBadge.textContent = "No problem";
      setCacheBadge("—", "muted");
      setBanner(
        response.contestGuard?.isActiveContest
          ? (response.contestGuard.reason ?? response.error)
          : response.error,
        !response.contestGuard?.isActiveContest,
      );
      resetChecklist();
      updateActionButtons();
      return;
    }

    activeProblem = response.problem;
    els.problemBadge.textContent = formatProblemBadge(activeProblem);

    const draft = await cache.getCodeDraft(activeProblem.problemId);
    els.codeEditor.value = draft ?? "";

    if (isContestLocked) {
      setBanner(
        response.contestGuard.reason ??
          "Live contest detected — Practice / Upsolving only.",
      );
      setCacheBadge("Locked", "muted");
      resetChecklist();
      updateActionButtons();
      return;
    }

    resetChecklist();
    updateActionButtons();
    await checkArtifactStatus(activeProblem);
  } catch (err) {
    activeProblem = null;
    isContestLocked = false;
    setBanner(
      err instanceof Error ? err.message : "Failed to inspect active tab.",
      true,
    );
    updateActionButtons();
  }
}

async function init(): Promise<void> {
  buildChecklistDom();

  clientId = await cache.getOrCreateClientId();
  api.setClientId(clientId);
  els.settingsClientId.textContent = clientId;
  els.settingsVersion.textContent = EXTENSION_VERSION;
  await updateByokStatus();

  const lang = await cache.getPreferredLanguage();
  els.langSelect.value = lang;

  els.langSelect.addEventListener("change", () => {
    const selected = els.langSelect.value as SupportedLanguage;
    void cache.setPreferredLanguage(selected);
  });

  els.codeEditor.addEventListener("input", () => {
    if (!activeProblem) return;
    void cache.setCodeDraft(activeProblem.problemId, els.codeEditor.value);
  });

  els.refreshBtn.addEventListener("click", () => {
    void refreshActiveProblem();
  });

  els.runBtn.addEventListener("click", () => {
    void executeRun("CORRECTNESS");
  });

  els.rerunBtn.addEventListener("click", () => {
    void executeRun("CORRECTNESS");
  });

  els.stressBtn.addEventListener("click", () => {
    void executeRun("STRESS");
  });

  els.copyInputBtn.addEventListener("click", () => {
    const text = els.failureInput.textContent ?? "";
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        els.copyInputBtn.textContent = "Copied";
        setTimeout(() => {
          els.copyInputBtn.textContent = "Copy Input";
        }, 1200);
      })
      .catch(() => {
        els.copyInputBtn.textContent = "Copy failed";
        setTimeout(() => {
          els.copyInputBtn.textContent = "Copy Input";
        }, 1200);
      });
  });

  els.reportBtn.addEventListener("click", () => {
    if (!activeProblem) return;
    els.reportBtn.disabled = true;
    els.reportBtn.textContent = "Reporting...";
    void api
      .reportProblem(activeProblem.problemId, { reason: "WRONG_EXPECTED" })
      .then(() => {
        els.reportBtn.textContent = "Reported";
      })
      .catch(() => {
        els.reportBtn.disabled = false;
        els.reportBtn.textContent = "Report failed — retry";
      });
  });

  els.settingsBtn.addEventListener("click", () => {
    els.settingsByokInput.value = "";
    void updateByokStatus();
    els.settingsModal.classList.remove("hidden");
  });

  els.saveByokBtn.addEventListener("click", () => {
    const val = els.settingsByokInput.value.trim();
    void cache.setByokKey(val).then(async () => {
      els.settingsByokInput.value = "";
      await updateByokStatus();
    });
  });

  els.clearByokBtn.addEventListener("click", () => {
    void cache.clearByokKey().then(async () => {
      els.settingsByokInput.value = "";
      await updateByokStatus();
    });
  });

  els.closeSettingsBtn.addEventListener("click", () => {
    els.settingsModal.classList.add("hidden");
  });

  els.settingsModal.addEventListener("click", (e) => {
    if (e.target === els.settingsModal) {
      els.settingsModal.classList.add("hidden");
    }
  });

  window.addEventListener("pagehide", () => {
    abortPendingPoll();
  });

  if (typeof chrome !== "undefined" && chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(() => {
      void refreshActiveProblem();
    });
  }

  await refreshActiveProblem();
}

void init();