export interface ContestGuardStatus {
  isActiveContest: boolean;
  reason?: string;
}

const ACTIVE_PHASE_RE =
  /\b(?:contest\s+is\s+running|coding\s+phase|before\s+the\s+end)\b/i;

/**
 * Client-side UX/policy safeguard (not a hard security boundary; the backend
 * enforces its own live-contest check). Detects active running Codeforces
 * contests so the Side Panel can display a Practice / Upsolving Only banner
 * and disable execution during live rounds.
 */
export function detectActiveContest(
  doc: Document,
  urlString: string,
): ContestGuardStatus {
  let pathname = "";
  try {
    pathname = new URL(urlString).pathname;
  } catch {
    return { isActiveContest: false };
  }

  // Problemset URLs are always archive/upsolving
  if (/^\/problemset\//i.test(pathname)) {
    return { isActiveContest: false };
  }

  const phaseEl = doc.querySelector(".contest-state-phase");
  const phaseText = (phaseEl?.textContent ?? "").trim();
  if (ACTIVE_PHASE_RE.test(phaseText)) {
    return {
      isActiveContest: true,
      reason: "Live Codeforces contest in progress — Practice / Upsolving only.",
    };
  }

  // Fallback: check sidebar roundboxes for a running-contest countdown
  const sidebarBoxes = doc.querySelectorAll("#sidebar .roundbox");
  for (const box of Array.from(sidebarBoxes)) {
    const text = (box.textContent ?? "").replace(/\s+/g, " ").trim();
    const hasCountdown = box.querySelector(".countdown") !== null;
    if (ACTIVE_PHASE_RE.test(text) || (hasCountdown && /\bremaining\b/i.test(text))) {
      return {
        isActiveContest: true,
        reason: "Live Codeforces contest in progress — Practice / Upsolving only.",
      };
    }
  }

  return { isActiveContest: false };
}
