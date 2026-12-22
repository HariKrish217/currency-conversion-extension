import test from "node:test";
import assert from "node:assert/strict";

import {
  cleanOCRText,
  repairBrokenNumbers,
  checkNumericGuardrails
} from "../utils/text-validator.js";
import { extractAllPrices, parseCurrency } from "../utils/currency-parser.js";
import { extractJSON, validateSchema } from "../utils/ai-response-validator.js";
import { reconcileBill } from "../utils/bill-validator.js";
import { getRates } from "../services/exchange-rate-service.js";
import { convertMultiplePrices } from "../services/currency-service.js";
import { extractPricesFromOCR } from "../services/ocr-service.js";
import {
  checkAvailability,
  matchInstalledModel
} from "../services/ai-service.js";
import { exportBillToCSV } from "../services/document-service.js";

test("cleanOCRText preserves commas and currency symbols (fixes ₹2,099 bug)", () => {
  const raw = "Total:  ₹2,099.50 |  Item $1,234.00\n";
  const cleaned = cleanOCRText(raw);
  assert.ok(cleaned.includes("₹2,099.50"), `Expected comma preserved, got: ${cleaned}`);
  assert.ok(cleaned.includes("$1,234.00"), `Expected comma preserved, got: ${cleaned}`);
});

test("repairBrokenNumbers turns 1O0 into 100 (fixes 1.0 bug)", () => {
  assert.equal(repairBrokenNumbers("1O0"), "100");
  assert.equal(repairBrokenNumbers("₹2,O99"), "₹2,099");
  assert.equal(repairBrokenNumbers("Total $ 12 . 99"), "Total $ 12.99");
});

test("extractPricesFromOCR extracts ALL prices instead of only the first", () => {
  const ocr = "Subtotal ₹2,099\nTax ₹180\nGrand Total $1O0";
  const { prices } = extractPricesFromOCR(ocr);
  assert.equal(prices.length, 3);
  assert.equal(prices[0].from, "INR");
  assert.equal(prices[0].amount, 2099);
  assert.equal(prices[1].amount, 180);
  assert.equal(prices[2].from, "USD");
  assert.equal(prices[2].amount, 100);
});

test("currency-parser flags ambiguous symbols ($, ¥, Rs)", () => {
  const usd = parseCurrency("$49.99");
  assert.equal(usd.ambiguous, true);
  assert.ok(usd.possibleCodes.includes("CAD"));

  const eur = parseCurrency("€49.99");
  assert.equal(eur.ambiguous, false);
  assert.equal(eur.from, "EUR");

  const prices = extractAllPrices("¥500 and Rs. 1,250");
  assert.equal(prices.length, 2);
  assert.equal(prices[0].ambiguous, true);
  assert.equal(prices[1].ambiguous, true);
  assert.equal(prices[1].amount, 1250);
});

test("numeric guardrails flag silent numeric changes", () => {
  const ok = checkNumericGuardrails("Total ₹2,099 and tax ₹100", "Total: ₹2,099, tax: ₹100");
  assert.equal(ok.safe, true);

  const bad = checkNumericGuardrails("Total ₹2,099", "Total ₹2,990");
  assert.equal(bad.safe, false);
  assert.ok(bad.differences.length > 0);
});

test("ai-response-validator extracts JSON from markdown fences and prose", () => {
  const res = extractJSON('Here you go:\n```json\n{"currency":"USD","amount":42}\n```');
  assert.equal(res.ok, true);
  const schemaCheck = validateSchema(res.value, { currency: "string", amount: "number" });
  assert.equal(schemaCheck.valid, true);
});

test("exchange-rate-service uses fresh cache and falls back to stale cache on failure", async () => {
  const store = {};
  const storage = {
    async get(key) { return { [key]: store[key] }; },
    async set(obj) { Object.assign(store, obj); }
  };

  let now = 1_000_000;
  let calls = 0;

  const okFetch = async () => {
    calls++;
    return {
      ok: true,
      async json() {
        return { rates: { USD: 1, INR: 84, EUR: 0.92 } };
      }
    };
  };

  // 1. Network fetch
  const r1 = await getRates("USD", { storage, fetchFn: okFetch, nowFn: () => now });
  assert.equal(r1.source, "network");
  assert.equal(r1.stale, false);
  assert.equal(calls, 1);

  // 2. Fresh cache hit
  now += 5 * 60 * 1000;
  const r2 = await getRates("USD", { storage, fetchFn: okFetch, nowFn: () => now });
  assert.equal(r2.source, "cache");
  assert.equal(calls, 1);

  // 3. Stale cache fallback when API fails
  now += 60 * 60 * 1000;
  const failingFetch = async () => { throw new Error("Network down"); };
  const r3 = await getRates("USD", { storage, fetchFn: failingFetch, nowFn: () => now });
  assert.equal(r3.source, "stale-cache");
  assert.equal(r3.stale, true);
  assert.equal(r3.rates.INR, 84);
});

test("convertMultiplePrices converts every detected price", async () => {
  const storage = {
    async get() { return {}; },
    async set() {}
  };
  const fetchFn = async () => ({
    ok: true,
    async json() { return { rates: { INR: 80, EUR: 0.9, USD: 1 } }; }
  });

  const prices = extractAllPrices("$10 and $25.50");
  const results = await convertMultiplePrices(prices, "INR", { storage, fetchFn });
  assert.equal(results.length, 2);
  assert.equal(results[0].converted, 800);
  assert.equal(results[1].converted, 2040);
});

test("ai-service detects dual mode, text-only fallback, and CORS 403", async () => {
  assert.equal(matchInstalledModel("qwen2.5:3b", ["qwen2.5:3b-instruct"]), "qwen2.5:3b-instruct");

  const dual = await checkAvailability({
    fetchFn: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { models: [{ name: "qwen2.5:3b" }, { name: "qwen2.5vl:3b" }] };
      }
    })
  });
  assert.equal(dual.mode, "dual");
  assert.equal(dual.online, true);

  const textOnly = await checkAvailability({
    fetchFn: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { models: [{ name: "qwen2.5:3b" }] };
      }
    })
  });
  assert.equal(textOnly.mode, "text-only");
  assert.equal(textOnly.visionModel.available, false);

  const corsBlocked = await checkAvailability({
    fetchFn: async () => ({ ok: false, status: 403 })
  });
  assert.equal(corsBlocked.corsError, true);
  assert.equal(corsBlocked.mode, "offline");
});

test("bill-validator reconciles totals and flags conflicts and missing fields separately", () => {
  const bill = {
    currency: "USD",
    items: [
      { name: "Widget", qty: 2, unit_price: 10, line_total: 20 },
      { name: "Gadget", qty: 1, unit_price: 15, line_total: 20 } // conflict!
    ],
    subtotal: 40,
    tax: 4,
    discount: null, // missing!
    total: 44
  };

  const result = reconcileBill(bill);
  assert.equal(result.isReconciled, false);
  assert.equal(result.conflicts.length, 1);
  assert.ok(result.missing.includes("discount"));
  assert.equal(result.computedTotal, 44);

  const csv = exportBillToCSV(result);
  assert.ok(csv.includes("Widget,2,10,20,20,"));
  assert.ok(csv.includes("Gadget,1,15,20,15,conflict"));
});
