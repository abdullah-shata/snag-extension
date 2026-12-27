export interface SamplePair {
  input: string;
  output: string;
}

export interface JudgeHints {
  floatEps?: string;
  special?: boolean;
  interactive?: boolean;
}

export interface ScrapedProblem {
  problemId: string;
  title: string;
  statement: string;
  samples: SamplePair[];
  judgeHints?: JudgeHints;
}

export const MAX_STATEMENT_BYTES = 16 * 1024;
export const MAX_SAMPLES_BYTES = 16 * 1024;

export class ScraperError extends Error {
  readonly code:
    | "INVALID_URL"
    | "MISSING_STATEMENT"
    | "MISSING_SAMPLES"
    | "STATEMENT_TOO_LARGE"
    | "SAMPLES_TOO_LARGE";

  constructor(
    code: ScraperError["code"],
    message: string,
  ) {
    super(message);
    this.name = "ScraperError";
    this.code = code;
  }
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/**
 * Parse a Codeforces problem URL into canonical `cf_<contestId>_<INDEX>`.
 * Supports `/contest/<id>/problem/<index>` and `/problemset/problem/<id>/<index>`.
 */
export function parseProblemIdFromUrl(urlString: string): string | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  if (
    url.hostname !== "codeforces.com" &&
    url.hostname !== "www.codeforces.com"
  ) {
    return null;
  }

  const contestMatch = url.pathname.match(
    /^\/contest\/(\d+)\/problem\/([A-Za-z0-9]+)\/?$/i,
  );
  if (contestMatch?.[1] && contestMatch[2]) {
    return `cf_${contestMatch[1]}_${contestMatch[2].toUpperCase()}`;
  }

  const problemsetMatch = url.pathname.match(
    /^\/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)\/?$/i,
  );
  if (problemsetMatch?.[1] && problemsetMatch[2]) {
    return `cf_${problemsetMatch[1]}_${problemsetMatch[2].toUpperCase()}`;
  }

  return null;
}

function normalizeLatex(tex: string): string {
  return tex
    .replace(/\\(?:le|leq)\b/g, "<=")
    .replace(/\\(?:ge|geq)\b/g, ">=")
    .replace(/\\(?:neq|ne)\b/g, "!=")
    .replace(/\\cdot\b/g, "*")
    .replace(/\\times\b/g, "*")
    .replace(/\\(?:dots|ldots|cdots)\b/g, "...")
    .replace(/\\lt\b/g, "<")
    .replace(/\\gt\b/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Clone a DOM element and normalize MathJax / sup / sub nodes to readable text
 * without losing numeric bounds or constraints.
 */
export function normalizeMathNodeText(root: Element): string {
  const clone = root.cloneNode(true) as Element;
  const doc = root.ownerDocument;

  // Replace MathJax 2 <script type="math/tex"> with normalized text and drop rendered spans
  const mathScripts = Array.from(
    clone.querySelectorAll('script[type^="math/tex"]'),
  );
  for (const script of mathScripts) {
    const normalized = normalizeLatex(script.textContent ?? "");
    const textNode = doc.createTextNode(` ${normalized} `);
    script.replaceWith(textNode);
  }

  for (const mjx of Array.from(
    clone.querySelectorAll(
      ".MathJax, .MathJax_Preview, .MathJax_Display, .MJX_Assistive_MathML",
    ),
  )) {
    mjx.remove();
  }

  // Handle MathJax 3 containers if present without <script type="math/tex">
  for (const container of Array.from(clone.querySelectorAll("mjx-container"))) {
    const assistive = container.querySelector("mjx-assistive-mml");
    const raw =
      container.getAttribute("aria-label") ??
      assistive?.textContent ??
      container.textContent ??
      "";
    container.replaceWith(doc.createTextNode(` ${normalizeLatex(raw)} `));
  }

  // Preserve exponents and subscripts in HTML (e.g. 10<sup>9</sup> -> 10^9)
  for (const sup of Array.from(clone.querySelectorAll("sup"))) {
    const val = (sup.textContent ?? "").trim();
    sup.replaceWith(doc.createTextNode(val ? `^${val}` : ""));
  }
  for (const sub of Array.from(clone.querySelectorAll("sub"))) {
    const val = (sub.textContent ?? "").trim();
    sub.replaceWith(doc.createTextNode(val ? `_${val}` : ""));
  }

  // Add newlines around block elements so paragraphs stay readable
  for (const br of Array.from(clone.querySelectorAll("br"))) {
    br.replaceWith(doc.createTextNode("\n"));
  }
  for (const block of Array.from(clone.querySelectorAll("p, li, div"))) {
    block.append(doc.createTextNode("\n"));
  }

  return (clone.textContent ?? "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function extractPreText(pre: Element): string {
  const lineDivs = pre.querySelectorAll(".test-example-line");
  if (lineDivs.length > 0) {
    return Array.from(lineDivs)
      .map((div) => (div.textContent ?? "").replace(/\r\n/g, "\n"))
      .join("\n")
      .trimEnd();
  }

  const clone = pre.cloneNode(true) as Element;
  for (const br of Array.from(clone.querySelectorAll("br"))) {
    br.replaceWith(pre.ownerDocument.createTextNode("\n"));
  }
  return (clone.textContent ?? "").replace(/\r\n/g, "\n").trim();
}

function extractSamples(statementEl: Element): SamplePair[] {
  const pairs: SamplePair[] = [];
  const sampleTests = statementEl.querySelectorAll(".sample-tests .sample-test");

  for (const testBlock of Array.from(sampleTests)) {
    const inputs = Array.from(testBlock.querySelectorAll(".input pre"));
    const outputs = Array.from(testBlock.querySelectorAll(".output pre"));
    const count = Math.min(inputs.length, outputs.length);
    for (let i = 0; i < count; i++) {
      const inp = inputs[i];
      const out = outputs[i];
      if (!inp || !out) continue;
      pairs.push({
        input: extractPreText(inp),
        output: extractPreText(out),
      });
    }
  }

  return pairs;
}

export function detectJudgeHints(statementText: string): JudgeHints | undefined {
  const lower = statementText.toLowerCase();
  const hints: JudgeHints = {};

  // Float tolerance detection
  if (
    /absolute\s+or\s+relative\s+error|relative\s+or\s+absolute\s+error|decimal\s+places/.test(
      lower,
    )
  ) {
    const epsMatch = statementText.match(
      /(?:10\s*\^\s*\{?\s*(-\d+)\s*\}?|1e(-\d+)|0\.0+1)/i,
    );
    if (epsMatch) {
      if (epsMatch[1]) {
        hints.floatEps = `1e${epsMatch[1]}`;
      } else if (epsMatch[2]) {
        hints.floatEps = `1e${epsMatch[2]}`;
      } else {
        hints.floatEps = epsMatch[0];
      }
    } else {
      hints.floatEps = "1e-6";
    }
  }

  // Special judge / multiple valid answers detection
  if (
    /\b(?:print\s+any|output\s+any|any\s+valid|if\s+there\s+are\s+multiple|any\s+of\s+them)\b/.test(
      lower,
    )
  ) {
    hints.special = true;
  }

  // Interactive problem detection
  if (
    /\b(?:this\s+is\s+an\s+interactive|interactive\s+problem|flush\s+the\s+output)\b/.test(
      lower,
    )
  ) {
    hints.interactive = true;
  }

  return Object.keys(hints).length > 0 ? hints : undefined;
}

export function scrapeProblemFromDocument(
  doc: Document,
  urlString: string,
): ScrapedProblem {
  const problemId = parseProblemIdFromUrl(urlString);
  if (!problemId) {
    throw new ScraperError(
      "INVALID_URL",
      `URL is not a supported Codeforces problem page: ${urlString}`,
    );
  }

  const statementEl = doc.querySelector(".problem-statement");
  if (!statementEl) {
    throw new ScraperError(
      "MISSING_STATEMENT",
      "Could not find .problem-statement on page.",
    );
  }

  const titleEl = statementEl.querySelector(".header .title");
  const title = (titleEl?.textContent ?? "").replace(/\s+/g, " ").trim() || problemId;

  const samples = extractSamples(statementEl);
  if (samples.length === 0) {
    throw new ScraperError(
      "MISSING_SAMPLES",
      "Could not find official sample input/output pairs.",
    );
  }

  // Clone statement without sample-tests so statement stays focused on prose + constraints
  const statementClone = statementEl.cloneNode(true) as Element;
  for (const sampleNode of Array.from(
    statementClone.querySelectorAll(".sample-tests"),
  )) {
    sampleNode.remove();
  }

  const statement = normalizeMathNodeText(statementClone);
  const statementBytes = utf8ByteLength(statement);
  if (statementBytes > MAX_STATEMENT_BYTES) {
    throw new ScraperError(
      "STATEMENT_TOO_LARGE",
      `Problem statement exceeds ${MAX_STATEMENT_BYTES} UTF-8 bytes (${statementBytes} bytes).`,
    );
  }

  const samplesBytes = utf8ByteLength(JSON.stringify(samples));
  if (samplesBytes > MAX_SAMPLES_BYTES) {
    throw new ScraperError(
      "SAMPLES_TOO_LARGE",
      `Sample tests exceed ${MAX_SAMPLES_BYTES} UTF-8 bytes (${samplesBytes} bytes).`,
    );
  }

  const judgeHints = detectJudgeHints(statement);

  return {
    problemId,
    title,
    statement,
    samples,
    ...(judgeHints ? { judgeHints } : {}),
  };
}
