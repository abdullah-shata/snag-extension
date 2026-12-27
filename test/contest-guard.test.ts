import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { detectActiveContest } from "../src/contest-guard.js";

function makeDoc(html: string): Document {
  return new JSDOM(html).window.document;
}

describe("detectActiveContest", () => {
  it("flags active running contests via .contest-state-phase", () => {
    const doc = makeDoc(`
      <div id="sidebar">
        <div class="roundbox sidebox">
          <div class="contest-state-phase">Contest is running</div>
          <span class="countdown">01:23:45</span>
        </div>
      </div>
    `);

    const status = detectActiveContest(
      doc,
      "https://codeforces.com/contest/2040/problem/C",
    );
    assert.equal(status.isActiveContest, true);
    assert.ok(status.reason);
  });

  it("allows finished contests and problemset upsolving", () => {
    const finishedDoc = makeDoc(`
      <div id="sidebar">
        <div class="roundbox sidebox">
          <div class="contest-state-phase">Finished</div>
        </div>
      </div>
    `);

    assert.equal(
      detectActiveContest(
        finishedDoc,
        "https://codeforces.com/contest/2040/problem/C",
      ).isActiveContest,
      false,
    );

    assert.equal(
      detectActiveContest(
        finishedDoc,
        "https://codeforces.com/problemset/problem/2040/C",
      ).isActiveContest,
      false,
    );
  });
});
