import type { SupportedLanguage } from "../cache/local";
import type { JudgeHints, SamplePair } from "../scraper";

export type ArtifactStatus =
  | "READY"
  | "GENERATING"
  | "NOT_CACHED"
  | "UNSUPPORTED"
  | "NEEDS_REVIEW"
  | "GENERATION_COOLDOWN";

export interface ArtifactReadyPayload {
  status: "READY";
  problemId?: string;
  promptVersion?: string;
  judgeType?: string;
  expiresAt?: number;
  quotaRemaining?: number;
}

export interface ArtifactGeneratingPayload {
  status: "GENERATING";
  retryAfterMs: number;
}

export interface ArtifactNotCachedPayload {
  status: "NOT_CACHED";
}

export interface ArtifactUnsupportedPayload {
  status: "UNSUPPORTED";
  reason?: string;
}

export interface ArtifactNeedsReviewPayload {
  status: "NEEDS_REVIEW";
  reason?: string;
}

export interface ArtifactCooldownPayload {
  status: "GENERATION_COOLDOWN";
  retryAfterMs?: number;
  reason?: string;
}

export type ArtifactLookupResult =
  | ArtifactReadyPayload
  | ArtifactGeneratingPayload
  | ArtifactNotCachedPayload
  | ArtifactUnsupportedPayload
  | ArtifactNeedsReviewPayload
  | ArtifactCooldownPayload;

export interface BackendJudgeHints {
  judgeType?: "EXACT" | "FLOAT_EPS" | "SPECIAL" | "INTERACTIVE";
  epsilon?: number | null;
}

export interface ResolveArtifactRequest {
  title: string;
  statement: string;
  samples: SamplePair[];
  judgeHints?: JudgeHints | BackendJudgeHints;
  clientId?: string;
}

export interface ForbiddenPayload {
  error?: string;
  status?: string;
  code?: string;
  message?: string;
  challengeUrl?: string;
  [key: string]: unknown;
}

export type ResolveArtifactResult =
  | ArtifactReadyPayload
  | ArtifactGeneratingPayload
  | ArtifactUnsupportedPayload
  | ArtifactNeedsReviewPayload
  | ArtifactCooldownPayload
  | {
      status: "FORBIDDEN";
      payload: ForbiddenPayload;
    };

export type VerifyStatusResponse =
  | { status: "READY"; verificationToken: string }
  | { status: "PENDING" };

export type RunMode = "CORRECTNESS" | "STRESS";

export type ChecklistCategory =
  | "SAMPLES"
  | "ALL_MIN"
  | "MAX_VALUES_SMALL_N"
  | "ALTERNATING_MIN_MAX"
  | "BOUNDARY_SPECIAL"
  | "RANDOM_MID"
  | "MAX_N_STRESS";

export type CaseVerdict = "PASSED" | "FAILED" | "WA" | "TLE" | "RE" | "CE";

export interface RunCaseResult {
  category: ChecklistCategory | string;
  verdict: CaseVerdict;
}

export interface RunRequest {
  problemId: string;
  mode: RunMode;
  lang: SupportedLanguage;
  source: string;
  clientId?: string;
}

export interface RunPassedResponse {
  verdict: "PASSED";
  mode: RunMode;
  cases: RunCaseResult[];
  caseCount?: number;
  quotaRemaining?: number;
}

export interface RunFailedResponse {
  verdict: Exclude<CaseVerdict, "PASSED">;
  failedCategory: ChecklistCategory | string;
  seed: number | string;
  input: string;
  actualOutput: string;
  expectedOutput: string;
  cases?: RunCaseResult[];
  quotaRemaining?: number;
}

export type RunResponse = RunPassedResponse | RunFailedResponse;

export type ReportReason = "WRONG_EXPECTED" | "BAD_CONSTRAINTS" | "TLE_BRUTE";

export interface ReportRequest {
  reason: ReportReason;
}

export interface ReportResponse {
  ok: boolean;
}