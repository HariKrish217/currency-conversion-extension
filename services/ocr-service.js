/**
 * OCR preprocessing and price extraction service.
 * Wraps deterministic text cleanup and multi-price parsing.
 */

import { cleanOCRText, repairBrokenNumbers } from "../utils/text-validator.js";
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
