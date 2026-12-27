import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";
import {
  MAX_SAMPLES_BYTES,
  MAX_STATEMENT_BYTES,
  ScraperError,
  detectJudgeHints,
  parseProblemIdFromUrl,
  scrapeProblemFromDocument,
} from "../src/scraper.js";

function makeDoc(html: string): Document {
  return new JSDOM(html).window.document;
}

describe("parseProblemIdFromUrl", () => {
  it("parses contest and problemset URLs to canonical cf_<id>_<INDEX>", () => {
    assert.equal(
      parseProblemIdFromUrl("https://codeforces.com/contest/2040/problem/c"),
      "cf_2040_C",
    );
    assert.equal(
      parseProblemIdFromUrl("https://codeforces.com/problemset/problem/1999/f1"),
      "cf_1999_F1",
    );
  });

  it("returns null for non-problem or non-codeforces URLs", () => {
    assert.equal(parseProblemIdFromUrl("https://codeforces.com/contests"), null);
    assert.equal(parseProblemIdFromUrl("https://example.com/contest/1/problem/A"), null);
    assert.equal(parseProblemIdFromUrl("not-a-url"), null);
  });
});

describe("scrapeProblemFromDocument", () => {
  it("normalizes MathJax and HTML bounds and extracts samples", () => {
    const doc = makeDoc(`
      <div class="problem-statement">
        <div class="header">
          <div class="title">C. Trinity</div>
          <div class="time-limit">2 seconds</div>
        </div>
        <div>
          <p>Given
            <span class="MathJax">1 ≤ n ≤ 2⋅10^5</span>
            <script type="math/tex">1 \\le n \\le 2 \\cdot 10^5</script>
            and values up to 10<sup>9</sup>, array a<sub>i</sub>.
          </p>
        </div>
        <div class="sample-tests">
          <div class="sample-test">
            <div class="input"><pre><div class="test-example-line">2</div><div class="test-example-line">3 4</div></pre></div>
            <div class="output"><pre>1</pre></div>
          </div>
        </div>
      </div>
    `);

    const scraped = scrapeProblemFromDocument(
      doc,
      "https://codeforces.com/contest/2040/problem/C",
    );

    assert.equal(scraped.problemId, "cf_2040_C");
    assert.equal(scraped.title, "C. Trinity");
    assert.match(scraped.statement, /1 <= n <= 2 \* 10\^5/);
    assert.match(scraped.statement, /10\^9/);
    assert.match(scraped.statement, /a_i/);
    assert.deepEqual(scraped.samples, [{ input: "2\n3 4", output: "1" }]);
  });

  it("detects FLOAT_EPS, SPECIAL, and INTERACTIVE judge cues", () => {
    const floatHints = detectJudgeHints(
      "Your answer is accepted if its absolute or relative error does not exceed 10^{-9}.",
    );
    assert.deepEqual(floatHints, { floatEps: "1e-9" });

    const specialHints = detectJudgeHints(
      "If there are multiple solutions, print any of them.",
    );
    assert.deepEqual(specialHints, { special: true });

    const interactiveHints = detectJudgeHints(
      "This is an interactive problem. Remember to flush the output.",
    );
    assert.deepEqual(interactiveHints, { interactive: true });
  });

  it("enforces <= 16 KB UTF-8 limit on statement and samples", () => {
    const hugeBody = "a".repeat(MAX_STATEMENT_BYTES + 200);
    const largeStmtDoc = makeDoc(`
      <div class="problem-statement">
        <div class="header"><div class="title">A. Huge</div></div>
        <div><p>${hugeBody}</p></div>
        <div class="sample-tests">
          <div class="sample-test">
            <div class="input"><pre>1</pre></div>
            <div class="output"><pre>1</pre></div>
          </div>
        </div>
      </div>
    `);

    assert.throws(
      () =>
        scrapeProblemFromDocument(
          largeStmtDoc,
          "https://codeforces.com/contest/1/problem/A",
        ),
      (err: unknown) =>
        err instanceof ScraperError && err.code === "STATEMENT_TOO_LARGE",
    );

    const hugeSample = "9".repeat(MAX_SAMPLES_BYTES + 100);
    const largeSampleDoc = makeDoc(`
      <div class="problem-statement">
        <div class="header"><div class="title">A. Big Sample</div></div>
        <div><p>Short statement.</p></div>
        <div class="sample-tests">
          <div class="sample-test">
            <div class="input"><pre>${hugeSample}</pre></div>
            <div class="output"><pre>1</pre></div>
          </div>
        </div>
      </div>
    `);

    assert.throws(
      () =>
        scrapeProblemFromDocument(
          largeSampleDoc,
          "https://codeforces.com/contest/1/problem/A",
        ),
      (err: unknown) =>
        err instanceof ScraperError && err.code === "SAMPLES_TOO_LARGE",
    );
  });
});
