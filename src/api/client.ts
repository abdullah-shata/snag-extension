import { BACKEND_BASE_URL } from "../config";
import type { JudgeHints } from "../scraper";
import type {
  ArtifactLookupResult,
  BackendJudgeHints,
  ForbiddenPayload,
  ReportRequest,
  ReportResponse,
  ResolveArtifactRequest,
  ResolveArtifactResult,
  RunCaseResult,
  RunRequest,
  RunResponse,
  VerifyStatusResponse,
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export interface SnagApiClientOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  clientId?: string;
  timeoutMs?: number;
}

export interface PollOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_BASE_DELAY_MS = 500;
const DEFAULT_MAX_DELAY_MS = 8_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

function parseRetryAfterMs(body: Record<string, unknown>): number | undefined {
  if (typeof body.retryAfterMs === "number" && body.retryAfterMs > 0) {
    return body.retryAfterMs;
  }
  if (typeof body.retryAfter === "number" && Number.isFinite(body.retryAfter)) {
    return Math.max(0, body.retryAfter * 1000 - Date.now());
  }
  return undefined;
}

function parseCooldownReason(body: Record<string, unknown>): string | undefined {
  if (typeof body.reason === "string" && body.reason) return body.reason;
  if (typeof body.status === "string" && body.status !== "GENERATION_COOLDOWN") {
    return body.status;
  }
  return undefined;
}

export function normalizeJudgeHints(
  hints?: JudgeHints | BackendJudgeHints,
): BackendJudgeHints | undefined {
  if (!hints) return undefined;
  const raw = hints as unknown as Record<string, unknown>;

  if (
    raw.judgeType === "EXACT" ||
    raw.judgeType === "FLOAT_EPS" ||
    raw.judgeType === "SPECIAL" ||
    raw.judgeType === "INTERACTIVE"
  ) {
    const eps =
      typeof raw.epsilon === "number" &&
      Number.isFinite(raw.epsilon) &&
      raw.epsilon > 0
        ? raw.epsilon
        : undefined;
    return {
      judgeType: raw.judgeType,
      ...(eps !== undefined ? { epsilon: eps } : {}),
    };
  }

  if (raw.interactive === true) return { judgeType: "INTERACTIVE" };
  if (raw.special === true) return { judgeType: "SPECIAL" };

  if (
    raw.floatEps !== undefined &&
    raw.floatEps !== null &&
    raw.floatEps !== false
  ) {
    const parsed =
      typeof raw.floatEps === "number"
        ? raw.floatEps
        : typeof raw.floatEps === "string"
          ? Number(raw.floatEps)
          : NaN;
    return Number.isFinite(parsed) && parsed > 0
      ? { judgeType: "FLOAT_EPS", epsilon: parsed }
      : { judgeType: "FLOAT_EPS" };
  }

  return undefined;
}

export class SnagApiClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private clientId?: string;

  constructor(options: SnagApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? BACKEND_BASE_URL).replace(/\/+$/, "");
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.clientId = options.clientId;
  }

  setClientId(clientId: string): void {
    this.clientId = clientId;
  }

  isSafeChallengeUrl(rawUrl: string): boolean {
    try {
      const candidate = new URL(rawUrl);
      const allowed = new URL(this.baseUrl);
      return (
        candidate.origin === allowed.origin && candidate.pathname === "/verify"
      );
    } catch {
      return false;
    }
  }

  private async request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    if (init.signal) {
      if (init.signal.aborted) {
        controller.abort();
      } else {
        init.signal.addEventListener("abort", () => controller.abort(), {
          once: true,
        });
      }
    }

    try {
      return await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async getArtifact(
    problemId: string,
    signal?: AbortSignal,
  ): Promise<ArtifactLookupResult> {
    const headers: Record<string, string> = {};
    if (this.clientId) {
      headers["X-Snag-Client-Id"] = this.clientId;
    }

    const res = await this.request(
      `/v1/problems/${encodeURIComponent(problemId)}/artifact`,
      { method: "GET", headers, signal },
    );
    const body = (await parseJsonSafe(res)) as Record<string, unknown>;

    switch (res.status) {
      case 200:
        return {
          status: "READY",
          problemId:
            typeof body.problemId === "string" ? body.problemId : problemId,
          promptVersion:
            typeof body.promptVersion === "string"
              ? body.promptVersion
              : undefined,
          judgeType:
            typeof body.judgeType === "string" ? body.judgeType : undefined,
          expiresAt:
            typeof body.expiresAt === "number" ? body.expiresAt : undefined,
          quotaRemaining:
            typeof body.quotaRemaining === "number"
              ? body.quotaRemaining
              : undefined,
        };
      case 202:
        return {
          status: "GENERATING",
          retryAfterMs:
            typeof body.retryAfterMs === "number" && body.retryAfterMs > 0
              ? body.retryAfterMs
              : DEFAULT_BASE_DELAY_MS,
        };
      case 404:
        return { status: "NOT_CACHED" };
      case 422:
        return {
          status: "UNSUPPORTED",
          reason: typeof body.reason === "string" ? body.reason : undefined,
        };
      case 423:
        return {
          status: "NEEDS_REVIEW",
          reason: typeof body.reason === "string" ? body.reason : undefined,
        };
      case 503:
        return {
          status: "GENERATION_COOLDOWN",
          retryAfterMs: parseRetryAfterMs(body),
          reason: parseCooldownReason(body),
        };
      default:
        throw new ApiError(
          res.status,
          `Unexpected status ${res.status} from GET artifact`,
          body,
        );
    }
  }

  async resolveArtifact(
    problemId: string,
    payload: ResolveArtifactRequest,
    extraHeaders?: Record<string, string>,
  ): Promise<ResolveArtifactResult> {
    const clientId = payload.clientId ?? this.clientId;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(extraHeaders ?? {}),
      ...(clientId ? { "X-Snag-Client-Id": clientId } : {}),
    };

    const normalizedHints = normalizeJudgeHints(payload.judgeHints);
    const bodyToSend = {
      title: payload.title,
      statement: payload.statement,
      samples: payload.samples,
      ...(normalizedHints ? { judgeHints: normalizedHints } : {}),
      ...(clientId ? { clientId } : {}),
    };

    const res = await this.request(
      `/v1/problems/${encodeURIComponent(problemId)}/artifact/resolve`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(bodyToSend),
      },
    );

    const body = (await parseJsonSafe(res)) as Record<string, unknown>;

    switch (res.status) {
      case 200:
        return {
          status: "READY",
          problemId:
            typeof body.problemId === "string" ? body.problemId : problemId,
          promptVersion:
            typeof body.promptVersion === "string"
              ? body.promptVersion
              : undefined,
          judgeType:
            typeof body.judgeType === "string" ? body.judgeType : undefined,
          expiresAt:
            typeof body.expiresAt === "number" ? body.expiresAt : undefined,
          quotaRemaining:
            typeof body.quotaRemaining === "number"
              ? body.quotaRemaining
              : undefined,
        };
      case 202:
        return {
          status: "GENERATING",
          retryAfterMs:
            typeof body.retryAfterMs === "number" && body.retryAfterMs > 0
              ? body.retryAfterMs
              : DEFAULT_BASE_DELAY_MS,
        };
      case 403:
        return {
          status: "FORBIDDEN",
          payload: body as ForbiddenPayload,
        };
      case 422:
        return {
          status: "UNSUPPORTED",
          reason: typeof body.reason === "string" ? body.reason : undefined,
        };
      case 423:
        return {
          status: "NEEDS_REVIEW",
          reason: typeof body.reason === "string" ? body.reason : undefined,
        };
      case 503:
        return {
          status: "GENERATION_COOLDOWN",
          retryAfterMs: parseRetryAfterMs(body),
          reason: parseCooldownReason(body),
        };
      default:
        throw new ApiError(
          res.status,
          `Unexpected status ${res.status} from POST resolve`,
          body,
        );
    }
  }

  async pollVerifyStatus(
    state: string,
    options: PollOptions = {},
  ): Promise<VerifyStatusResponse> {
    const maxAttempts = options.maxAttempts ?? 40;
    const baseDelayMs = options.baseDelayMs ?? 1_500;
    const maxDelayMs = options.maxDelayMs ?? 5_000;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (options.signal?.aborted) {
        return { status: "PENDING" };
      }

      const res = await this.request(
        `/v1/verify/status?state=${encodeURIComponent(state)}`,
        { method: "GET", signal: options.signal },
      );
      const body = (await parseJsonSafe(res)) as Record<string, unknown>;
      if (!res.ok) {
        throw new ApiError(
          res.status,
          `Verify status failed with status ${res.status}`,
          body,
        );
      }

      if (
        body.status === "READY" &&
        typeof body.verificationToken === "string" &&
        body.verificationToken.trim().length > 0
      ) {
        return {
          status: "READY",
          verificationToken: body.verificationToken.trim(),
        };
      }

      const waitMs = Math.min(maxDelayMs, Math.round(baseDelayMs * 1.25 ** attempt));
      await this.sleepFn(waitMs);
    }

    return { status: "PENDING" };
  }

  async pollArtifact(
    problemId: string,
    options: PollOptions = {},
  ): Promise<ArtifactLookupResult> {
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

    let lastResult: ArtifactLookupResult = await this.getArtifact(
      problemId,
      options.signal,
    );

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (lastResult.status !== "GENERATING") {
        return lastResult;
      }
      if (options.signal?.aborted) {
        return lastResult;
      }
      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const waitMs = Math.min(
        maxDelayMs,
        Math.max(lastResult.retryAfterMs, expDelay),
      );
      await this.sleepFn(waitMs);
      lastResult = await this.getArtifact(problemId, options.signal);
    }

    return lastResult;
  }

  async runSolution(payload: RunRequest): Promise<RunResponse> {
    const clientId = payload.clientId ?? this.clientId;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(clientId ? { "X-Snag-Client-Id": clientId } : {}),
    };

    const res = await this.request("/v1/runs", {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...payload,
        ...(clientId ? { clientId } : {}),
      }),
    });

    const body = (await parseJsonSafe(res)) as Record<string, unknown>;
    if (!res.ok) {
      throw new ApiError(
        res.status,
        `Run failed with status ${res.status}`,
        body,
      );
    }

    if (body.verdict === "PASSED") {
      const casesArr = Array.isArray(body.cases)
        ? (body.cases as RunCaseResult[])
        : [];
      const caseCount =
        typeof body.cases === "number" ? body.cases : casesArr.length;
      return {
        verdict: "PASSED",
        mode: (body.mode as RunRequest["mode"]) ?? payload.mode,
        cases: casesArr,
        caseCount,
        quotaRemaining:
          typeof body.quotaRemaining === "number"
            ? body.quotaRemaining
            : undefined,
      };
    }

    return {
      verdict:
        body.verdict === "WA" ||
        body.verdict === "TLE" ||
        body.verdict === "RE" ||
        body.verdict === "CE" ||
        body.verdict === "FAILED"
          ? body.verdict
          : "FAILED",
      failedCategory:
        typeof body.failedCategory === "string"
          ? body.failedCategory
          : "UNKNOWN",
      seed:
        typeof body.seed === "number" || typeof body.seed === "string"
          ? body.seed
          : "",
      input: typeof body.input === "string" ? body.input : "",
      actualOutput:
        typeof body.actualOutput === "string" ? body.actualOutput : "",
      expectedOutput:
        typeof body.expectedOutput === "string" ? body.expectedOutput : "",
      cases: Array.isArray(body.cases)
        ? (body.cases as RunCaseResult[])
        : undefined,
      quotaRemaining:
        typeof body.quotaRemaining === "number"
          ? body.quotaRemaining
          : undefined,
    };
  }

  async reportProblem(
    problemId: string,
    payload: ReportRequest,
  ): Promise<ReportResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.clientId ? { "X-Snag-Client-Id": this.clientId } : {}),
    };

    const res = await this.request(
      `/v1/problems/${encodeURIComponent(problemId)}/reports`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      },
    );

    if (!res.ok) {
      const body = await parseJsonSafe(res);
      throw new ApiError(
        res.status,
        `Report failed with status ${res.status}`,
        body,
      );
    }

    return { ok: true };
  }
}