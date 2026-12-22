import test from "node:test";
import assert from "node:assert/strict";

import {
  parseQueryFallback,
  runCurrencyAssistant
} from "../services/assistant-service.js";

const mockStorage = {
  async get() { return {}; },
  async set() {}
};

const mockRates = {
  USD: { USD: 1, INR: 80, EUR: 0.9, JPY: 150 },
  EUR: { USD: 1.11, INR: 90, EUR: 1, JPY: 165 },
  INR: { USD: 0.0125, INR: 1, EUR: 0.011, JPY: 1.875 }
};

function makeMockFetch(ratesMap = mockRates) {
  return async (url) => {
    const code = url.split("/").pop();
    const rates = ratesMap[code];
    if (!rates) return { ok: false, status: 404 };
    return {
      ok: true,
      async json() { return { rates }; }
    };
  };
}

test("parseQueryFallback handles convert, sum, compare, and rate queries", () => {
  const conv = parseQueryFallback("convert $50 to INR", "USD");
  assert.equal(conv.intent, "convert");
  assert.equal(conv.targetCurrency, "INR");
  assert.deepEqual(conv.amounts, [{ value: 50, currency: "USD" }]);

  const sum = parseQueryFallback("total of $20 + €10 in INR", "USD");
  assert.equal(sum.intent, "sum");
  assert.equal(sum.amounts.length, 2);
  assert.equal(sum.targetCurrency, "INR");

  const cmp = parseQueryFallback("compare $100 vs €85 in INR", "USD");
  assert.equal(cmp.intent, "compare");
  assert.equal(cmp.amounts.length, 2);

  const rate = parseQueryFallback("USD to INR rate", "USD");
  assert.equal(rate.intent, "rate");
  assert.equal(rate.targetCurrency, "INR");
});

test("runCurrencyAssistant uses AI only for intent/entities and computes math in JS", async () => {
  const aiChat = async () => ({
    ok: true,
    data: {
      intent: "sum",
      amounts: [
        { value: 10, currency: "USD" },
        { value: 5, currency: "EUR" }
      ],
      targetCurrency: "INR"
    }
  });

  const res = await runCurrencyAssistant("What is ten dollars plus five euros in rupees?", {
    chatFn: aiChat,
    rateOptions: { storage: mockStorage, fetchFn: makeMockFetch() }
  });

  assert.equal(res.ok, true);
  assert.equal(res.source, "ai");
  assert.equal(res.intent, "sum");
  // 10 * 80 + 5 * 90 = 800 + 450 = 1250
  assert.equal(res.totalConverted, 1250);
  assert.ok(res.summary.includes("INR 1,250.00"));
});

test("runCurrencyAssistant handles compare intent deterministically", async () => {
  const res = await runCurrencyAssistant("compare $10 vs €10 in INR", {
    chatFn: async () => { throw new Error("Ollama offline"); },
    rateOptions: { storage: mockStorage, fetchFn: makeMockFetch() }
  });

  assert.equal(res.ok, true);
  assert.equal(res.source, "deterministic");
  assert.equal(res.intent, "compare");
  // €10 (900) vs $10 (800) => diff 100
  assert.ok(res.summary.includes("EUR 10.00"));
  assert.ok(res.summary.includes("INR 100.00"));
});

test("runCurrencyAssistant handles rate intent cleanly", async () => {
  const res = await runCurrencyAssistant("EUR to INR", {
    chatFn: async () => { throw new Error("Ollama offline"); },
    rateOptions: { storage: mockStorage, fetchFn: makeMockFetch() }
  });

  assert.equal(res.ok, true);
  assert.equal(res.intent, "rate");
  assert.equal(res.summary, "1 EUR = 90.0000 INR");
});

test("clean mouseup regex accepts clean prices and rejects prose", () => {
  // Mirror of content.js CLEAN_PRICE_REGEX
  const CLEAN_PRICE_REGEX =
    /^(?:(?:USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW)\s*\d[\d,]*(?:\.\d{1,2})?|(?:Rs\.?|[₹$€£¥])\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW))$/i;

  assert.equal(CLEAN_PRICE_REGEX.test("$49.99"), true);
  assert.equal(CLEAN_PRICE_REGEX.test("₹2,099"), true);
  assert.equal(CLEAN_PRICE_REGEX.test("Rs. 1,250.50"), true);
  assert.equal(CLEAN_PRICE_REGEX.test("100 EUR"), true);

  assert.equal(CLEAN_PRICE_REGEX.test("The price is $49.99 today"), false);
  assert.equal(CLEAN_PRICE_REGEX.test("hello world"), false);
  assert.equal(CLEAN_PRICE_REGEX.test("2026"), false);
});
