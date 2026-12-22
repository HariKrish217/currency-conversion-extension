/**
 * Currency parsing and multi-price extraction utilities.
 * Handles symbols ($, ₹, €, £, ¥), "Rs"/"Rs.", and common ISO codes.
 * Flags ambiguous symbols ($, ¥, Rs) for context-aware resolution.
 */

import { cleanOCRText, repairBrokenNumbers } from "./text-validator.js";

export const SYMBOL_TO_DEFAULT_CURRENCY = {
  "$": "USD",
  "₹": "INR",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "Rs": "INR",
  "Rs.": "INR"
};

export const AMBIGUOUS_SYMBOLS = {
  "$": ["USD", "CAD", "AUD", "SGD", "NZD", "HKD", "MXN"],
  "¥": ["JPY", "CNY"],
  "Rs": ["INR", "PKR", "LKR", "NPR"],
  "Rs.": ["INR", "PKR", "LKR", "NPR"]
};

export const SUPPORTED_ISO_CODES = new Set([
  "USD", "INR", "EUR", "GBP", "JPY", "CNY",
  "CAD", "AUD", "SGD", "AED", "CHF", "NZD",
  "HKD", "PKR", "LKR", "NPR", "MXN", "KRW"
]);

const PRICE_REGEX =
  /(?:(USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW)\s*(\d[\d,]*(?:\.\d{1,2})?)|(Rs\.?|[₹$€£¥])\s*(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s*(USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW))/gi;

/**
 * Normalizes a numeric string like "2,099.50" into a finite number.
 *
 * @param {string} rawNumber
 * @returns {number | null}
 */
export function parseAmount(rawNumber) {
  if (typeof rawNumber !== "string") return null;
  const cleaned = rawNumber.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/**
 * Extracts all currency prices from a text block.
 * Runs OCR cleanup and safe number repair first when `isOCR` is true.
 *
 * @param {string} text
 * @param {{ isOCR?: boolean }} [options]
 * @returns {Array<{
 *   raw: string,
 *   token: string,
 *   from: string,
 *   amount: number,
 *   ambiguous: boolean,
 *   possibleCodes: string[],
 *   index: number
 * }>}
 */
export function extractAllPrices(text, options = {}) {
  if (typeof text !== "string" || !text.trim()) return [];

  const prepared = options.isOCR
    ? repairBrokenNumbers(cleanOCRText(text))
    : text;

  const results = [];
  const regex = new RegExp(PRICE_REGEX.source, "gi");
  let match;

  while ((match = regex.exec(prepared)) !== null) {
    const raw = match[0].trim();
    const index = match.index;

    let token = "";
    let numberStr = "";
    let isIso = false;

    if (match[1] && match[2]) {
      token = match[1].toUpperCase();
      numberStr = match[2];
      isIso = true;
    } else if (match[3] && match[4]) {
      token = match[3].replace(/^rs\.?$/i, (m) => (m.endsWith(".") ? "Rs." : "Rs"));
      numberStr = match[4];
    } else if (match[5] && match[6]) {
      token = match[6].toUpperCase();
      numberStr = match[5];
      isIso = true;
    } else {
      continue;
    }

    const amount = parseAmount(numberStr);
    if (amount === null || amount < 0) continue;

    const from = isIso
      ? token
      : (SYMBOL_TO_DEFAULT_CURRENCY[token] || "USD");

    const possibleCodes = isIso
      ? [token]
      : (AMBIGUOUS_SYMBOLS[token] || [from]);

    results.push({
      raw,
      token,
      from,
      amount,
      ambiguous: !isIso && Object.prototype.hasOwnProperty.call(AMBIGUOUS_SYMBOLS, token),
      possibleCodes,
      index
    });
  }

  return results;
}

/**
 * Parses the first valid currency value from text.
 *
 * @param {string} text
 * @returns {{ raw: string, token: string, from: string, amount: number, ambiguous: boolean, possibleCodes: string[] } | null}
 */
export function parseCurrency(text) {
  const prices = extractAllPrices(text);
  if (prices.length === 0) return null;
  const { index: _ignored, ...first } = prices[0];
  return first;
}
