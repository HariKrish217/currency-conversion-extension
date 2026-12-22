/**
 * Natural-language currency assistant service (Phase 4).
 *
 * Design principle:
 * - Local Ollama (qwen2.5:3b) ONLY extracts structured intent & entities.
 * - JavaScript ALWAYS fetches live/cached exchange rates and performs ALL math.
 * - Includes a fast deterministic fallback parser when Ollama is offline.
 */

import { chat } from "./ai-service.js";
import { convertAmount, formatMoney, getTargetCurrency } from "./currency-service.js";
import {
  SUPPORTED_ISO_CODES,
  extractAllPrices
} from "../utils/currency-parser.js";

const VALID_INTENTS = new Set(["convert", "sum", "rate", "compare"]);

function normalizeCode(code, fallback) {
  const upper = String(code || "").toUpperCase().trim();
  if (SUPPORTED_ISO_CODES.has(upper)) return upper;
  return fallback;
}

/**
 * Extracts target currency hint from a phrase like "in INR", "to EUR", "into JPY".
 *
 * @param {string} query
 * @returns {string | null}
 */
function extractTargetCurrencyHint(query) {
  const match = query.match(/\b(?:to|in|into|as)\s+([A-Za-z]{3})\b/i);
  if (!match) return null;
  const code = match[1].toUpperCase();
  return SUPPORTED_ISO_CODES.has(code) ? code : null;
}

/**
 * Deterministic fallback parser for common natural-language currency queries.
 * Used when Ollama is offline or returns invalid JSON.
 *
 * @param {string} query
 * @param {string} [defaultTarget="USD"]
 * @returns {{
 *   intent: "convert" | "sum" | "rate" | "compare",
 *   amounts: Array<{ value: number, currency: string }>,
 *   targetCurrency: string,
 *   compareCurrencies?: string[],
 *   source: "deterministic"
 * } | null}
 */
export function parseQueryFallback(query, defaultTarget = "USD") {
  const text = String(query || "").trim();
  if (!text) return null;

  const targetHint = extractTargetCurrencyHint(text);
  const targetCurrency = targetHint || normalizeCode(defaultTarget, "USD");
  const prices = extractAllPrices(text);

  if (prices.length === 0) {
    // Handle pure rate query like "USD to INR rate" or "rate for EUR to JPY"
    const rateMatch = text.match(/\b([A-Za-z]{3})\s+(?:to|in|vs|\/)\s+([A-Za-z]{3})\b/i);
    if (rateMatch) {
      const from = rateMatch[1].toUpperCase();
      const to = rateMatch[2].toUpperCase();
      if (SUPPORTED_ISO_CODES.has(from) && SUPPORTED_ISO_CODES.has(to)) {
        return {
          intent: "rate",
          amounts: [{ value: 1, currency: from }],
          targetCurrency: to,
          source: "deterministic"
        };
      }
    }
    return null;
  }

  const amounts = prices.map((p) => ({ value: p.amount, currency: p.from }));

  if (/\b(sum|total|add|plus|combined)\b/i.test(text) || text.includes("+")) {
    return {
      intent: "sum",
      amounts,
      targetCurrency,
      source: "deterministic"
    };
  }

  if (/\b(compare|which is more|cheaper|higher|better|vs)\b/i.test(text) && amounts.length >= 2) {
    return {
      intent: "compare",
      amounts,
      targetCurrency,
      source: "deterministic"
    };
  }

  if (/\b(rate|exchange rate)\b/i.test(text) && amounts.length === 1 && amounts[0].value === 1) {
    return {
      intent: "rate",
      amounts,
      targetCurrency,
      source: "deterministic"
    };
  }

  return {
    intent: "convert",
    amounts,
    targetCurrency,
    source: "deterministic"
  };
}

/**
 * Validates and normalizes an AI-extracted intent/entity object.
 *
 * @param {any} raw
 * @param {string} defaultTarget
 */
function normalizeIntentPayload(raw, defaultTarget) {
  if (!raw || typeof raw !== "object") return null;

  const intent = VALID_INTENTS.has(String(raw.intent || "").toLowerCase())
    ? String(raw.intent).toLowerCase()
    : "convert";

  const rawAmounts = Array.isArray(raw.amounts) ? raw.amounts : [];
  const amounts = rawAmounts
    .map((item) => {
      const value = Number(item?.value);
      const currency = String(item?.currency || "").toUpperCase().trim();
      if (!Number.isFinite(value) || value < 0 || !SUPPORTED_ISO_CODES.has(currency)) {
        return null;
      }
      return { value, currency };
    })
    .filter(Boolean);

  if (amounts.length === 0) return null;

  const targetCurrency = normalizeCode(raw.targetCurrency, normalizeCode(defaultTarget, "USD"));

  return {
    intent,
    amounts,
    targetCurrency,
    source: "ai"
  };
}

/**
 * Runs the natural-language currency assistant:
 * 1. Extracts intent & entities via local Ollama (with deterministic fallback).
 * 2. Fetches exchange rates via JS service and computes all arithmetic deterministically.
 *
 * @param {string} query
 * @param {{
 *   defaultTarget?: string,
 *   chatFn?: typeof chat,
 *   rateOptions?: object,
 *   model?: string,
 *   timeoutMs?: number
 * }} [options]
 */
export async function runCurrencyAssistant(query, options = {}) {
  const trimmed = String(query || "").trim();
  if (!trimmed) {
    return { ok: false, error: "Please enter a currency question." };
  }

  const defaultTarget = normalizeCode(
    options.defaultTarget || (await getTargetCurrency()),
    "USD"
  );
  const chatFn = options.chatFn || chat;

  let parsed = null;
  let warning = null;

  try {
    const aiRes = await chatFn({
      model: options.model,
      timeoutMs: options.timeoutMs,
      numPredict: 200,
      json: true,
      system:
        `Extract currency intent and entities ONLY. Do NOT compute conversions. Allowed intents: convert, sum, rate, compare. Allowed ISO codes: ${[...SUPPORTED_ISO_CODES].join(",")}. Return JSON only: {"intent":"convert","amounts":[{"value":100,"currency":"USD"}],"targetCurrency":"${defaultTarget}"}`,
      prompt: `Query: ${trimmed}`
    });

    parsed = normalizeIntentPayload(aiRes?.data, defaultTarget);
    if (!parsed) {
      throw new Error("AI response did not contain valid currency entities.");
    }
  } catch (err) {
    parsed = parseQueryFallback(trimmed, defaultTarget);
    if (parsed) {
      warning = `Used deterministic parser (${err.message}).`;
    } else {
      return {
        ok: false,
        error: "Could not understand currency query. Try e.g. \"convert $50 to INR\" or \"$20 + €10 in INR\".",
        warning: err.message
      };
    }
  }

  const conversions = [];
  let anyStale = false;

  for (const item of parsed.amounts) {
    const conv = await convertAmount(
      item.value,
      item.currency,
      parsed.targetCurrency,
      options.rateOptions || {}
    );
    if (conv.stale) anyStale = true;

    conversions.push({
      originalValue: item.value,
      originalCurrency: item.currency,
      targetCurrency: parsed.targetCurrency,
      rate: conv.rate,
      converted: conv.converted,
      formattedOriginal: formatMoney(item.value, item.currency),
      formattedConverted: formatMoney(conv.converted, parsed.targetCurrency),
      stale: conv.stale
    });
  }

  let totalConverted = null;
  let summary = "";

  if (parsed.intent === "sum") {
    totalConverted =
      Math.round(
        conversions.reduce((acc, c) => acc + c.converted, 0) * 100
      ) / 100;
    const parts = conversions
      .map((c) => `${c.formattedOriginal} (${c.formattedConverted})`)
      .join(" + ");
    summary = `${parts} = ${formatMoney(totalConverted, parsed.targetCurrency)}`;
  } else if (parsed.intent === "compare") {
    const sorted = [...conversions].sort((a, b) => b.converted - a.converted);
    const highest = sorted[0];
    const lowest = sorted[sorted.length - 1];
    const diff = Math.round((highest.converted - lowest.converted) * 100) / 100;
    summary = `${highest.formattedOriginal} (${highest.formattedConverted}) is higher than ${lowest.formattedOriginal} (${lowest.formattedConverted}) by ${formatMoney(diff, parsed.targetCurrency)}.`;
  } else if (parsed.intent === "rate") {
    const first = conversions[0];
    summary = `1 ${first.originalCurrency} = ${first.rate.toFixed(4)} ${first.targetCurrency}`;
  } else {
    summary = conversions
      .map((c) => `${c.formattedOriginal} = ${c.formattedConverted}`)
      .join("\n");
  }

  if (anyStale) {
    summary += " (cached rates)";
  }

  return {
    ok: true,
    intent: parsed.intent,
    targetCurrency: parsed.targetCurrency,
    conversions,
    totalConverted,
    summary,
    source: parsed.source,
    stale: anyStale,
    warning
  };
}
