/**
 * OCR preprocessing, price extraction, and intelligent AI correction service.
 * Supports:
 * - Deterministic comma-safe cleanup and conservative number repair
 * - Local Ollama (qwen2.5:3b) OCR correction with compact JSON prompts
 * - Structured per-change diffs with accept/reject control
 * - Numeric guardrails to prevent silent numeric corruption
 */

import { chat } from "./ai-service.js";
import {
  checkNumericGuardrails,
  cleanOCRText,
  repairBrokenNumbers
} from "../utils/text-validator.js";
import { extractAllPrices } from "../utils/currency-parser.js";

/**
 * Cleans raw OCR output while preserving commas, decimals, and currency symbols.
 *
 * @param {string} rawText
 * @returns {string}
 */
export function preprocessOCRText(rawText) {
  return repairBrokenNumbers(cleanOCRText(rawText));
}

/**
 * Extracts all currency values from raw OCR text.
 *
 * @param {string} rawText
 * @returns {{
 *   rawText: string,
 *   cleanedText: string,
 *   prices: ReturnType<typeof extractAllPrices>
 * }}
 */
export function extractPricesFromOCR(rawText) {
  const raw = typeof rawText === "string" ? rawText : "";
  const cleanedText = preprocessOCRText(raw);
  const prices = extractAllPrices(cleanedText, { isOCR: false });

  return {
    rawText: raw,
    cleanedText,
    prices
  };
}

/**
 * Computes word/token-level changes between two strings so the user can
 * accept or reject each suggested OCR correction individually.
 *
 * @param {string} original
 * @param {string} corrected
 * @param {Array<{ original?: string, corrected?: string, reason?: string }>} [aiReasons]
 * @returns {Array<{
 *   id: string,
 *   original: string,
 *   corrected: string,
 *   reason: string,
 *   numericChanged: boolean,
 *   requiresReview: boolean,
 *   status: "pending"
 * }>}
 */
export function buildOCRChanges(original, corrected, aiReasons = []) {
  const origStr = typeof original === "string" ? original : "";
  const corrStr = typeof corrected === "string" ? corrected : "";
  if (origStr === corrStr) return [];

  const reasonMap = new Map();
  if (Array.isArray(aiReasons)) {
    for (const entry of aiReasons) {
      if (entry && typeof entry.original === "string" && typeof entry.corrected === "string") {
        reasonMap.set(`${entry.original}=>${entry.corrected}`, entry.reason || "OCR repair");
      }
    }
  }

  const origTokens = origStr.split(/(\s+)/);
  const corrTokens = corrStr.split(/(\s+)/);
  const changes = [];
  let changeIdx = 0;

  let i = 0;
  let j = 0;
  while (i < origTokens.length || j < corrTokens.length) {
    if (origTokens[i] === corrTokens[j]) {
      i++;
      j++;
      continue;
    }

    // If both current tokens are non-whitespace and the next token on both sides is identical whitespace
    // (or end of string), emit a crisp single-token change so adjacent edits stay independent.
    const nextOrig = origTokens[i + 1];
    const nextCorr = corrTokens[j + 1];
    const bothWords =
      origTokens[i]?.trim() && corrTokens[j]?.trim();
    const boundaryMatches =
      (nextOrig === undefined && nextCorr === undefined) ||
      (nextOrig !== undefined && nextCorr !== undefined && /^\s+$/.test(nextOrig) && nextOrig === nextCorr);

    if (bothWords && boundaryMatches) {
      const fromText = origTokens[i];
      const toText = corrTokens[j];
      const numericChanged = checkNumericGuardrails(fromText, toText).safe === false;
      const reason =
        reasonMap.get(`${fromText}=>${toText}`) ||
        (numericChanged
          ? "Numeric value changed — review carefully before accepting."
          : "OCR text/symbol correction");

      changes.push({
        id: `chg_${++changeIdx}`,
        original: fromText,
        corrected: toText,
        reason,
        numericChanged,
        requiresReview: numericChanged,
        status: "pending"
      });

      i++;
      j++;
      continue;
    }

    // Find next matching anchor token within a small lookahead window
    let foundI = -1;
    let foundJ = -1;
    const window = 6;
    outer: for (let di = 0; di <= window; di++) {
      for (let dj = 0; dj <= window; dj++) {
        if (di === 0 && dj === 0) continue;
        if (
          i + di < origTokens.length &&
          j + dj < corrTokens.length &&
          origTokens[i + di] === corrTokens[j + dj] &&
          origTokens[i + di].trim() !== ""
        ) {
          foundI = i + di;
          foundJ = j + dj;
          break outer;
        }
      }
    }

    const origChunk = foundI !== -1
      ? origTokens.slice(i, foundI).join("")
      : origTokens.slice(i).join("");
    const corrChunk = foundJ !== -1
      ? corrTokens.slice(j, foundJ).join("")
      : corrTokens.slice(j).join("");

    if (origChunk.trim() !== corrChunk.trim()) {
      const fromText = origChunk.trim();
      const toText = corrChunk.trim();
      const numericChanged =
        checkNumericGuardrails(fromText, toText).safe === false;

      const reason =
        reasonMap.get(`${fromText}=>${toText}`) ||
        (numericChanged
          ? "Numeric value changed — review carefully before accepting."
          : "OCR text/symbol correction");

      changes.push({
        id: `chg_${++changeIdx}`,
        original: fromText,
        corrected: toText,
        reason,
        numericChanged,
        requiresReview: numericChanged,
        status: "pending"
      });
    }

    if (foundI !== -1 && foundJ !== -1) {
      i = foundI;
      j = foundJ;
    } else {
      break;
    }
  }

  return changes;
}

/**
 * Applies user accept/reject decisions for individual OCR changes.
 * Only changes with decision === "accepted" (or true) are applied.
 *
 * @param {string} baseText
 * @param {Array<{ id: string, original: string, corrected: string }>} changes
 * @param {Record<string, "accepted" | "rejected" | "pending" | boolean>} decisions
 * @returns {string}
 */
export function applyOCRChanges(baseText, changes, decisions = {}) {
  let result = typeof baseText === "string" ? baseText : "";
  if (!Array.isArray(changes) || changes.length === 0) return result;

  let searchFrom = 0;
  for (const chg of changes) {
    const decision = decisions[chg.id];
    const accepted = decision === "accepted" || decision === true;
    if (!accepted || !chg.original) continue;

    const idx = result.indexOf(chg.original, searchFrom);
    if (idx !== -1) {
      result =
        result.slice(0, idx) +
        chg.corrected +
        result.slice(idx + chg.original.length);
      searchFrom = idx + chg.corrected.length;
    }
  }

  return result;
}

/**
 * Runs intelligent OCR correction using local Ollama (qwen2.5:3b) with
 * deterministic fallback and strict numeric guardrails.
 *
 * @param {string} rawText
 * @param {{
 *   chatFn?: typeof chat,
 *   model?: string,
 *   timeoutMs?: number
 * }} [options]
 * @returns {Promise<{
 *   original: string,
 *   preprocessed: string,
 *   corrected: string,
 *   changes: ReturnType<typeof buildOCRChanges>,
 *   numericGuardrail: ReturnType<typeof checkNumericGuardrails>,
 *   source: "ai" | "deterministic" | "unchanged",
 *   warning: string | null
 * }>}
 */
export async function correctOCRWithAI(rawText, options = {}) {
  const original = typeof rawText === "string" ? rawText.trim() : "";
  const preprocessed = preprocessOCRText(original);
  const chatFn = options.chatFn || chat;

  if (!original) {
    return {
      original: "",
      preprocessed: "",
      corrected: "",
      changes: [],
      numericGuardrail: checkNumericGuardrails("", ""),
      source: "unchanged",
      warning: null
    };
  }

  try {
    const response = await chatFn({
      model: options.model,
      timeoutMs: options.timeoutMs,
      numPredict: 384,
      json: true,
      system:
        'Fix OCR typos in receipts/prices only. Preserve all numbers and currency values verbatim unless an obvious OCR character misread (like O for 0). Return JSON only: {"corrected":"...","changes":[{"original":"...","corrected":"...","reason":"..."}]}',
      prompt: `OCR text:\n${preprocessed}`
    });

    const data = response?.data;
    const candidate =
      typeof data?.corrected === "string" && data.corrected.trim()
        ? data.corrected.trim()
        : preprocessed;

    const numericGuardrail = checkNumericGuardrails(preprocessed, candidate);
    const changes = buildOCRChanges(
      original,
      candidate,
      Array.isArray(data?.changes) ? data.changes : []
    );

    const warning = numericGuardrail.safe
      ? null
      : `Numeric guardrail flagged ${numericGuardrail.differences.length} change(s). Please review before accepting.`;

    return {
      original,
      preprocessed,
      corrected: candidate,
      changes,
      numericGuardrail,
      source: "ai",
      warning
    };
  } catch (err) {
    const changes = buildOCRChanges(original, preprocessed);
    const numericGuardrail = checkNumericGuardrails(original, preprocessed);

    return {
      original,
      preprocessed,
      corrected: preprocessed,
      changes,
      numericGuardrail,
      source: changes.length > 0 ? "deterministic" : "unchanged",
      warning: `AI correction unavailable (${err.message}). Applied deterministic OCR cleanup.`
    };
  }
}
