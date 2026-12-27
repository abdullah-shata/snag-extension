import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SnagApiClient } from "../src/api/client.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SnagApiClient", () => {
  it("polls 202 GENERATING with bounded exponential backoff until 200 READY", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    const client = new SnagApiClient({
      baseUrl: "https://api.snag.invalid",
      clientId: "client-uuid-1",
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      fetchFn: async () => {
        calls++;
        if (calls < 3) {
          return jsonResponse(202, { status: "GENERATING", retryAfterMs: 100 });
        }
        return jsonResponse(200, {
          status: "READY",
          problemId: "cf_2040_C",
          promptVersion: "v1",
        });
      },
    });

    const result = await client.pollArtifact("cf_2040_C", {
      maxAttempts: 5,
      baseDelayMs: 50,
      maxDelayMs: 1000,
    });

    assert.equal(result.status, "READY");
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [100, 100]);
  });

  it("returns typed FORBIDDEN on 403 without throwing and forwards extraHeaders", async () => {
    let capturedHeaders: Record<string, string> = {};

    const client = new SnagApiClient({
      baseUrl: "https://api.snag.invalid",
      clientId: "client-uuid-2",
      fetchFn: async (_input, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return jsonResponse(403, {
          code: "VERIFICATION_REQUIRED",
          challengeUrl: "https://api.snag.invalid/verify?state=abc",
        });
      },
    });

    const res = await client.resolveArtifact(
      "cf_2040_C",
      {
        title: "C. Trinity",
        statement: "1 <= n <= 2e5",
        samples: [{ input: "1", output: "1" }],
      },
      { "X-Snag-Verification": "tok-123" },
    );

    assert.equal(capturedHeaders["X-Snag-Client-Id"], "client-uuid-2");
    assert.equal(capturedHeaders["X-Snag-Verification"], "tok-123");
    assert.equal(res.status, "FORBIDDEN");
    if (res.status === "FORBIDDEN") {
      assert.equal(res.payload.code, "VERIFICATION_REQUIRED");
      assert.equal(
        res.payload.challengeUrl,
        "https://api.snag.invalid/verify?state=abc",
      );
    }
  });

  it("maps POST /v1/runs pass and fail responses accurately", async () => {
    let modeToReturn: "pass" | "fail" = "pass";

    const client = new SnagApiClient({
      baseUrl: "https://api.snag.invalid",
      clientId: "client-uuid-3",
      fetchFn: async () => {
        if (modeToReturn === "pass") {
          return jsonResponse(200, {
            verdict: "PASSED",
            mode: "CORRECTNESS",
            cases: [
              { category: "SAMPLES", verdict: "PASSED" },
              { category: "ALL_MIN", verdict: "PASSED" },
            ],
          });
        }
        return jsonResponse(200, {
          verdict: "FAILED",
          failedCategory: "BOUNDARY_SPECIAL",
          seed: 987654,
          input: "1\n0",
          actualOutput: "1",
          expectedOutput: "0",
        });
      },
    });

    const passed = await client.runSolution({
      problemId: "cf_2040_C",
      mode: "CORRECTNESS",
      lang: "cpp20",
      source: "int main() {}",
    });
    assert.equal(passed.verdict, "PASSED");
    if (passed.verdict === "PASSED") {
      assert.equal(passed.mode, "CORRECTNESS");
      assert.equal(passed.cases.length, 2);
    }

    modeToReturn = "fail";
    const failed = await client.runSolution({
      problemId: "cf_2040_C",
      mode: "CORRECTNESS",
      lang: "python3",
      source: "print(1)",
    });
    assert.equal(failed.verdict, "FAILED");
    if ("failedCategory" in failed) {
      assert.equal(failed.failedCategory, "BOUNDARY_SPECIAL");
      assert.equal(failed.seed, 987654);
      assert.equal(failed.input, "1\n0");
      assert.equal(failed.actualOutput, "1");
      assert.equal(failed.expectedOutput, "0");
    }
  });
});
