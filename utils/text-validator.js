/**
 * Text normalization, OCR cleanup, and numeric guardrail helpers.
 * Pure ES module — safe in Chrome MV3 service worker and Node.js tests.
 */

const CURRENCY_CHAR_CLASS = "₹$€£¥";

/**
 * Cleans noisy OCR text while preserving commas, decimal points,
 * currency symbols, and common numeric/punctuation separators.
 * Fixes known bug: previously stripped commas (breaking values like "₹2,099").
 *
 * @param {string} text
 * @returns {string}
 */
export function cleanOCRText(text) {
  if (typeof text !== "string") return "";

  return text
    .replace(new RegExp(`[^\\w\\s.,:\\-/+${CURRENCY_CHAR_CLASS}]`, "g"), " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\r?\n\s*/g, "\n")
    .trim();
}

/**
 * Conservatively repairs common OCR misreads inside numeric tokens.
 * Fixes known bug: previously turned "1O0" into "1.0" instead of "100".
 *
 * Rules:
 * - Letter O/o adjacent to digits inside a numeric token -> "0" (e.g. "1O0" -> "100", "2,O99" -> "2,099")
 * - Spaces directly around a comma between digits -> removed (e.g. "2 , 099" -> "2,099")
 * - Spaces directly around a decimal point before 1-2 cents digits -> removed (e.g. "12 . 99" -> "12.99")
 * - Two-space-separated decimal cents ONLY when preceded by a price symbol or decimal-like context?
 *   We avoid blindly merging unrelated integers like "2 15" into "2.15".
 *
 * @param {string} text
 * @returns {string}
 */
export function repairBrokenNumbers(text) {
  if (typeof text !== "string") return "";

  let repaired = text;

  // Replace O/o adjacent to digits inside number-like sequences (repeat to handle "1OO" / "1,O0O").
  let prev;
  do {
    prev = repaired;
    repaired = repaired
      .replace(/(\d)O(\d)/gi, "$10$2")
      .replace(/(\d)O(?=[,.\d\s]|$)/gi, "$10")
      .replace(/(^|[₹$€£¥\s,])O(\d)/gi, "$10$2");
  } while (repaired !== prev);

  // Repair OCR split around comma thousands separator: "2 , 099" -> "2,099"
  repaired = repaired.replace(/(\d)\s*,\s*(\d{3})\b/g, "$1,$2");

  // Repair OCR split around decimal point: "12 . 99" -> "12.99"
  repaired = repaired.replace(/(\d)\s*\.\s*(\d{1,2})\b/g, "$1.$2");

  // Repair legacy "1 g g 9" style noise only if clearly between digits
  repaired = repaired.replace(/(\d)\s?g\s?g\s?(\d)/gi, "$1.$2");

  // Collapse excess horizontal whitespace while preserving line breaks
  repaired = repaired.replace(/[ \t]+/g, " ").trim();

  return repaired;
}

/**
 * Extracts all numeric values from text (ignoring thousands commas).
 *
 * @param {string} text
 * @returns {number[]}
 */
export function extractNumbers(text) {
  if (typeof text !== "string") return [];
  const matches = text.match(/\d[\d,]*(?:\.\d+)?/g);
  if (!matches) return [];
  return matches
    .map((m) => Number(m.replace(/,/g, "")))
    .filter((n) => Number.isFinite(n));
}

/**
 * Checks whether an AI-corrected text introduces or drops numeric values
 * compared to the original text (numeric guardrail).
 *
 * @param {string} original
 * @param {string} candidate
 * @returns {{ safe: boolean, originalNumbers: number[], candidateNumbers: number[], differences: string[] }}
 */
export function checkNumericGuardrails(original, candidate) {
  const originalNumbers = extractNumbers(original);
  const candidateNumbers = extractNumbers(candidate);
  const differences = [];

  if (originalNumbers.length !== candidateNumbers.length) {
    differences.push(
      `Number count changed from ${originalNumbers.length} to ${candidateNumbers.length}`
    );
  }

  const maxLen = Math.max(originalNumbers.length, candidateNumbers.length);
  for (let i = 0; i < maxLen; i++) {
    const a = originalNumbers[i];
    const b = candidateNumbers[i];
    if (a !== b) {
      differences.push(`Position ${i}: ${a ?? "missing"} -> ${b ?? "missing"}`);
    }
  }

  return {
    safe: differences.length === 0,
    originalNumbers,
    candidateNumbers,
    differences
  };
}
