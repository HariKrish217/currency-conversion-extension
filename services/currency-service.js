/**
 * Currency conversion and context-aware currency detection service.
 * All arithmetic is performed deterministically in JavaScript.
 * Supports ambiguous symbols ($, ¥, Rs/Rs.) with confidence, reason, and manual override.
 */

import { chat } from "./ai-service.js";
import { getRates } from "./exchange-rate-service.js";
import {
  AMBIGUOUS_SYMBOLS,
  SUPPORTED_ISO_CODES,
  parseCurrency
} from "../utils/currency-parser.js";

const CONTEXT_HEURISTICS = [
  // $ disambiguation
  { symbols: ["$"], code: "CAD", confidence: 0.85, pattern: /\b(canada|canadian|toronto|vancouver|montreal|ottawa|cad|ca\$|c\$)\b/i, reason: "Matched Canadian context keyword/prefix." },
  { symbols: ["$"], code: "AUD", confidence: 0.85, pattern: /\b(australia|australian|sydney|melbourne|brisbane|perth|aud|au\$|a\$)\b/i, reason: "Matched Australian context keyword/prefix." },
  { symbols: ["$"], code: "SGD", confidence: 0.85, pattern: /\b(singapore|sgd|sg\$|s\$)\b/i, reason: "Matched Singapore context keyword/prefix." },
  { symbols: ["$"], code: "NZD", confidence: 0.85, pattern: /\b(new zealand|auckland|wellington|nzd|nz\$)\b/i, reason: "Matched New Zealand context keyword/prefix." },
  { symbols: ["$"], code: "HKD", confidence: 0.85, pattern: /\b(hong kong|hkd|hk\$)\b/i, reason: "Matched Hong Kong context keyword/prefix." },
  { symbols: ["$"], code: "MXN", confidence: 0.82, pattern: /\b(mexico|mexican|mxn|mex\$)\b/i, reason: "Matched Mexican context keyword/prefix." },
  { symbols: ["$"], code: "USD", confidence: 0.8, pattern: /\b(usa|united states|u\.s\.|new york|california|usd|us\$)\b/i, reason: "Matched US context keyword/prefix." },

  // ¥ disambiguation
  { symbols: ["¥"], code: "CNY", confidence: 0.88, pattern: /\b(china|chinese|shanghai|beijing|shenzhen|rmb|yuan|cny|cn¥)\b/i, reason: "Matched Chinese context keyword/prefix." },
  { symbols: ["¥"], code: "JPY", confidence: 0.88, pattern: /\b(japan|japanese|tokyo|osaka|kyoto|yen|jpy|jp¥)\b/i, reason: "Matched Japanese context keyword/prefix." },

  // Rs / Rs. disambiguation
  { symbols: ["Rs", "Rs."], code: "PKR", confidence: 0.88, pattern: /\b(pakistan|pakistani|karachi|lahore|islamabad|pkr)\b/i, reason: "Matched Pakistani context keyword." },
  { symbols: ["Rs", "Rs."], code: "LKR", confidence: 0.88, pattern: /\b(sri lanka|colombo|kandy|lkr)\b/i, reason: "Matched Sri Lankan context keyword." },
  { symbols: ["Rs", "Rs."], code: "NPR", confidence: 0.88, pattern: /\b(nepal|kathmandu|npr)\b/i, reason: "Matched Nepalese context keyword." },
  { symbols: ["Rs", "Rs."], code: "INR", confidence: 0.85, pattern: /\b(india|indian|mumbai|delhi|bengaluru|bangalore|chennai|hyderabad|gst|cgst|sgst|inr|₹)\b/i, reason: "Matched Indian context keyword/tax term." }
];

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
 * Applies fast deterministic heuristics to disambiguate $, ¥, or Rs/Rs.
 *
 * @param {{ token?: string, raw?: string, ambiguous?: boolean }} price
 * @param {string} contextText
 * @returns {{ detectedCurrency: string, confidence: number, reason: string } | null}
 */
export function detectCurrencyWithHeuristics(price, contextText = "") {
  const token = price?.token || "";
  if (!token || !AMBIGUOUS_SYMBOLS[token]) return null;

  const haystack = `${price?.raw || ""} ${contextText || ""}`.trim();
  if (!haystack) return null;

  for (const rule of CONTEXT_HEURISTICS) {
    if (rule.symbols.includes(token) && rule.pattern.test(haystack)) {
      return {
        detectedCurrency: rule.code,
        confidence: rule.confidence,
        reason: rule.reason
      };
    }
  }

  return null;
}

/**
 * Context-aware currency detection for ambiguous symbols ($, ¥, Rs/Rs.).
 * Order of resolution:
 * 1. Unambiguous symbol / ISO code -> immediate confidence 1.0
 * 2. Deterministic context heuristics -> fast, zero-GPU
 * 3. Local Ollama (qwen2.5:3b) -> validated strictly against possibleCodes
 * 4. Default symbol mapping with lower confidence
 *
 * @param {{ raw: string, token: string, from: string, amount: number, ambiguous?: boolean, possibleCodes?: string[] }} price
 * @param {string} [contextText=""]
 * @param {{ chatFn?: typeof chat, model?: string, timeoutMs?: number }} [options]
 */
export async function detectCurrencyContext(price, contextText = "", options = {}) {
  const token = price?.token || "";
  const possibleCodes = Array.isArray(price?.possibleCodes) && price.possibleCodes.length > 0
    ? price.possibleCodes
    : (AMBIGUOUS_SYMBOLS[token] || [price?.from || "USD"]);

  if (!price?.ambiguous && !AMBIGUOUS_SYMBOLS[token]) {
    return {
      raw: price?.raw || "",
      token,
      detectedCurrency: price?.from || "USD",
      confidence: 1.0,
      reason: `Unambiguous currency identifier (${token || price?.from}).`,
      ambiguous: false,
      possibleCodes,
      source: "unambiguous"
    };
  }

  // 1. Check fast deterministic heuristics first
  const heuristic = detectCurrencyWithHeuristics(price, contextText);
  if (heuristic) {
    return {
      raw: price?.raw || "",
      token,
      detectedCurrency: heuristic.detectedCurrency,
      confidence: heuristic.confidence,
      reason: heuristic.reason,
      ambiguous: true,
      possibleCodes,
      source: "heuristic"
    };
  }

  // 2. Ask local Ollama only when meaningful context is available
  const trimmedContext = String(contextText || "").trim();
  const chatFn = options.chatFn || chat;
  if (trimmedContext.length >= 6) {
    try {
      const response = await chatFn({
        model: options.model,
        timeoutMs: options.timeoutMs,
        numPredict: 120,
        json: true,
        system:
          `Identify the currency code for "${price.raw}" from allowed codes [${possibleCodes.join(", ")}] using context. Return JSON only: {"currency":"CODE","confidence":0.0-1.0,"reason":"short reason"}`,
        prompt: `Context:\n${trimmedContext.slice(0, 500)}`
      });

      const code = String(response?.data?.currency || "").toUpperCase();
      const rawConf = Number(response?.data?.confidence);
      const confidence = Number.isFinite(rawConf)
        ? Math.min(1, Math.max(0, rawConf))
        : 0.6;
      const reason =
        typeof response?.data?.reason === "string" && response.data.reason.trim()
          ? response.data.reason.trim()
          : "Inferred from surrounding text via local AI.";

      if (possibleCodes.includes(code)) {
        return {
          raw: price.raw,
          token,
          detectedCurrency: code,
          confidence,
          reason,
          ambiguous: true,
          possibleCodes,
          source: "ai"
        };
      }
    } catch {
      // Fall through cleanly to default symbol mapping
    }
  }

  // 3. Default fallback with low confidence
  return {
    raw: price?.raw || "",
    token,
    detectedCurrency: price?.from || possibleCodes[0] || "USD",
    confidence: 0.45,
    reason: `Ambiguous symbol "${token}" with no clear regional context; defaulting to ${price?.from || possibleCodes[0] || "USD"}.`,
    ambiguous: true,
    possibleCodes,
    source: "default"
  };
}

/**
 * Applies a manual user override to a currency detection result.
 *
 * @param {object} detection
 * @param {string} overrideCode
 */
export function applyManualCurrencyOverride(detection, overrideCode) {
  const code = String(overrideCode || "").toUpperCase();
  if (!SUPPORTED_ISO_CODES.has(code)) {
    throw new Error(`Unsupported currency code: ${code}`);
  }

  return {
    ...detection,
    detectedCurrency: code,
    confidence: 1.0,
    reason: `Manually overridden by user to ${code}.`,
    source: "manual",
    overridden: true
  };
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
