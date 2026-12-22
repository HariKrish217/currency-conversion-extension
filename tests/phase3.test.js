import test from "node:test";
import assert from "node:assert/strict";

import {
  applyOCRChanges,
  buildOCRChanges,
  correctOCRWithAI
} from "../services/ocr-service.js";
import {
  applyManualCurrencyOverride,
  detectCurrencyContext,
  detectCurrencyWithHeuristics
} from "../services/currency-service.js";
import { parseCurrency } from "../utils/currency-parser.js";

test("buildOCRChanges produces per-change entries and flags numeric changes", () => {
  const changes = buildOCRChanges("Totla ₹2,099", "Total ₹2,999");
  assert.equal(changes.length, 2);
  assert.equal(changes[0].original, "Totla");
  assert.equal(changes[0].corrected, "Total");
  assert.equal(changes[0].numericChanged, false);

  assert.equal(changes[1].original, "₹2,099");
  assert.equal(changes[1].corrected, "₹2,999");
  assert.equal(changes[1].numericChanged, true);
  assert.equal(changes[1].requiresReview, true);
});

test("applyOCRChanges applies only accepted changes", () => {
  const base = "Totla ₹2,099";
  const changes = buildOCRChanges(base, "Total ₹2,999");

  const result = applyOCRChanges(base, changes, {
    [changes[0].id]: "accepted",
    [changes[1].id]: "rejected"
  });
  assert.equal(result, "Total ₹2,099");
});

test("correctOCRWithAI validates AI output with numeric guardrails", async () => {
  const mockChat = async () => ({
    ok: true,
    data: {
      corrected: "Total ₹2,999",
      changes: [{ original: "₹2,099", corrected: "₹2,999", reason: "Guessed digit" }]
    }
  });

  const res = await correctOCRWithAI("Totla ₹2,099", { chatFn: mockChat });
  assert.equal(res.source, "ai");
  assert.equal(res.numericGuardrail.safe, false);
  assert.ok(res.warning.includes("Numeric guardrail flagged"));
});

test("correctOCRWithAI falls back to deterministic cleanup when Ollama is offline", async () => {
  const failingChat = async () => {
    throw new Error("Connection refused");
  };

  const res = await correctOCRWithAI("Total $1O0", { chatFn: failingChat });
  assert.equal(res.source, "deterministic");
  assert.equal(res.corrected, "Total $100");
  assert.ok(res.warning.includes("AI correction unavailable"));
});

test("detectCurrencyWithHeuristics disambiguates $, ¥, and Rs", () => {
  const cad = detectCurrencyWithHeuristics(
    parseCurrency("$45.00"),
    "Shipped from Toronto, Canada"
  );
  assert.equal(cad.detectedCurrency, "CAD");
  assert.ok(cad.confidence >= 0.8);

  const cny = detectCurrencyWithHeuristics(
    parseCurrency("¥120"),
    "Order fulfilled in Shanghai, RMB total"
  );
  assert.equal(cny.detectedCurrency, "CNY");

  const pkr = detectCurrencyWithHeuristics(
    parseCurrency("Rs. 1,500"),
    "Invoice billed in Karachi, Pakistan"
  );
  assert.equal(pkr.detectedCurrency, "PKR");

  const inr = detectCurrencyWithHeuristics(
    parseCurrency("Rs 2,099"),
    "Includes 18% GST"
  );
  assert.equal(inr.detectedCurrency, "INR");
});

test("detectCurrencyContext returns unambiguous currencies immediately", async () => {
  const eur = await detectCurrencyContext(parseCurrency("€99.00"), "random text");
  assert.equal(eur.detectedCurrency, "EUR");
  assert.equal(eur.confidence, 1.0);
  assert.equal(eur.source, "unambiguous");
});

test("detectCurrencyContext uses AI for ambiguous symbols without heuristic match and validates allowed codes", async () => {
  const aiValid = await detectCurrencyContext(
    parseCurrency("$50"),
    "Bought a maple leaf sweater at the local market",
    {
      chatFn: async () => ({
        ok: true,
        data: { currency: "CAD", confidence: 0.78, reason: "Maple leaf suggests Canada." }
      })
    }
  );
  assert.equal(aiValid.source, "ai");
  assert.equal(aiValid.detectedCurrency, "CAD");
  assert.equal(aiValid.confidence, 0.78);

  // Reject hallucinated code outside possibleCodes for "¥" ([JPY, CNY])
  const aiInvalid = await detectCurrencyContext(
    parseCurrency("¥500"),
    "Bought ramen at a street stall",
    {
      chatFn: async () => ({
        ok: true,
        data: { currency: "EUR", confidence: 0.9, reason: "Hallucinated." }
      })
    }
  );
  assert.equal(aiInvalid.source, "default");
  assert.equal(aiInvalid.detectedCurrency, "JPY");
});

test("applyManualCurrencyOverride sets manual source and full confidence", () => {
  const base = { detectedCurrency: "USD", confidence: 0.45, source: "default" };
  const overridden = applyManualCurrencyOverride(base, "aud");
  assert.equal(overridden.detectedCurrency, "AUD");
  assert.equal(overridden.confidence, 1.0);
  assert.equal(overridden.source, "manual");
  assert.equal(overridden.overridden, true);
});
