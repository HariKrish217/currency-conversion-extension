/**
 * Currency conversion service.
 * All arithmetic is performed deterministically in JavaScript.
 */

import { getRates } from "./exchange-rate-service.js";
import { parseCurrency } from "../utils/currency-parser.js";

/**
 * Retrieves the user's preferred target currency from chrome.storage.sync.
 *
 * @returns {Promise<string>}
 */
export async function getTargetCurrency() {
  if (typeof chrome !== "undefined" && chrome.storage?.sync) {
    const data = await chrome.storage.sync.get("targetCurrency");
    return (data.targetCurrency || "USD").toUpperCase();
  }
  return "USD";
}

/**
 * Saves the user's preferred target currency.
 *
 * @param {string} currencyCode
 */
export async function setTargetCurrency(currencyCode) {
  const code = String(currencyCode || "USD").toUpperCase();
  if (typeof chrome !== "undefined" && chrome.storage?.sync) {
    await chrome.storage.sync.set({ targetCurrency: code });
  }
  return code;
}

/**
 * Formats a numeric amount cleanly with tabular readability.
 *
 * @param {number} amount
 * @param {string} currencyCode
 * @returns {string}
 */
export function formatMoney(amount, currencyCode) {
  const code = String(currencyCode || "").toUpperCase();
  if (!Number.isFinite(amount)) return `${code} —`;
  return `${code} ${amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/**
 * Converts a single numeric amount from one currency to another.
 *
 * @param {number} amount
 * @param {string} from
 * @param {string} to
 * @param {object} [rateOptions]
 */
export async function convertAmount(amount, from, to, rateOptions = {}) {
  const src = String(from || "").toUpperCase();
  const dst = String(to || "").toUpperCase();

  if (!Number.isFinite(amount)) {
    throw new Error("Invalid conversion amount.");
  }

  if (src === dst) {
    return {
      amount,
      from: src,
      to: dst,
      rate: 1,
      converted: amount,
      stale: false,
      updatedAt: Date.now(),
      source: "identity"
    };
  }

  const rateResult = await getRates(src, rateOptions);
  const rate = rateResult.rates[dst];

  if (!Number.isFinite(rate)) {
    throw new Error(`Exchange rate unavailable for ${dst}`);
  }

  const converted = amount * rate;
  if (!Number.isFinite(converted)) {
    throw new Error("Currency conversion produced an invalid result.");
  }

  return {
    amount,
    from: src,
    to: dst,
    rate,
    converted,
    stale: rateResult.stale,
    updatedAt: rateResult.updatedAt,
    source: rateResult.source,
    warning: rateResult.warning
  };
}

/**
 * Converts all parsed price entries to a target currency.
 * Fixes known bug: previously only converted the first OCR price.
 *
 * @param {Array<{ raw: string, from: string, amount: number, ambiguous?: boolean, possibleCodes?: string[] }>} prices
 * @param {string} to
 * @param {object} [rateOptions]
 */
export async function convertMultiplePrices(prices, to, rateOptions = {}) {
  if (!Array.isArray(prices) || prices.length === 0) return [];

  const target = String(to || (await getTargetCurrency())).toUpperCase();
  const results = [];

  for (const price of prices) {
    try {
      const conv = await convertAmount(price.amount, price.from, target, rateOptions);
      results.push({
        raw: price.raw,
        from: price.from,
        to: target,
        amount: price.amount,
        converted: conv.converted,
        rate: conv.rate,
        formatted: formatMoney(conv.converted, target),
        ambiguous: Boolean(price.ambiguous),
        possibleCodes: price.possibleCodes || [price.from],
        stale: conv.stale,
        warning: conv.warning,
        error: null
      });
    } catch (err) {
      results.push({
        raw: price.raw,
        from: price.from,
        to: target,
        amount: price.amount,
        converted: null,
        rate: null,
        formatted: null,
        ambiguous: Boolean(price.ambiguous),
        possibleCodes: price.possibleCodes || [price.from],
        stale: false,
        error: err.message
      });
    }
  }

  return results;
}

/**
 * Parses and converts a single currency text snippet.
 *
 * @param {string} text
 * @param {string} [to]
 * @param {object} [rateOptions]
 */
export async function convertTextSelection(text, to, rateOptions = {}) {
  const parsed = parseCurrency(text);
  if (!parsed) return null;

  const target = String(to || (await getTargetCurrency())).toUpperCase();
  const conv = await convertAmount(parsed.amount, parsed.from, target, rateOptions);

  return {
    ...parsed,
    to: target,
    converted: conv.converted,
    rate: conv.rate,
    formatted: `${parsed.raw} = ${formatMoney(conv.converted, target)}`,
    stale: conv.stale,
    warning: conv.warning
  };
}
