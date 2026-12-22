import test from "node:test";
import assert from "node:assert/strict";

import {
  analyzeBillDocument,
  applyBillEdits,
  convertBill,
  crossVerifyBillSources,
  exportBillToCSV,
  exportBillToJSON
} from "../services/document-service.js";

const mockStorage = {
  async get() { return {}; },
  async set() {}
};

const mockFetch = async () => ({
  ok: true,
  async json() { return { rates: { USD: 1, INR: 80, EUR: 0.9 } }; }
});

test("crossVerifyBillSources flags OCR vs Vision conflicts and preserves mode", () => {
  const ocrBill = {
    currency: "USD",
    items: [{ name: "Coffee", qty: 2, unit_price: 5, line_total: 10 }],
    subtotal: 10,
    tax: 1,
    discount: 0,
    total: 11
  };
  const visionBill = {
    currency: "USD",
    items: [{ name: "Coffee", qty: 2, unit_price: 5, line_total: 12 }], // conflict!
    subtotal: 12,
    tax: 1,
    discount: 0,
    total: 13
  };

  const res = crossVerifyBillSources(ocrBill, visionBill);
  assert.equal(res.mode, "dual-verified");
  assert.equal(res.sourceConflicts.length, 3); // item line_total, subtotal, total
  assert.equal(res.sourceConflicts[0].ocrValue, 10);
  assert.equal(res.sourceConflicts[0].visionValue, 12);
});

test("analyzeBillDocument runs dual-source sequentially and converts full bill", async () => {
  const callOrder = [];
  const res = await analyzeBillDocument({
    ocrText: "Coffee 2 x $5 = $10\nTax $1\nTotal $11",
    imageDataUrl: "data:image/jpeg;base64,AAAA",
    targetCurrency: "INR",
    checkAvailabilityFn: async () => ({
      online: true,
      textModel: { available: true, name: "qwen2.5:3b", matchedTag: "qwen2.5:3b" },
      visionModel: { available: true, name: "qwen2.5vl:3b", matchedTag: "qwen2.5vl:3b" }
    }),
    downscaleFn: async (url) => {
      callOrder.push("downscale");
      return url;
    },
    chatFn: async ({ model, images }) => {
      callOrder.push(images?.length ? `vision:${model}` : `text:${model}`);
      return {
        ok: true,
        data: {
          currency: "USD",
          items: [{ name: "Coffee", qty: 2, unit_price: 5, line_total: 10, unreadable: false }],
          subtotal: 10,
          tax: 1,
          discount: 0,
          total: 11,
          unreadableFields: []
        }
      };
    },
    rateOptions: { storage: mockStorage, fetchFn: mockFetch }
  });

  assert.deepEqual(callOrder, ["text:qwen2.5:3b", "downscale", "vision:qwen2.5vl:3b"]);
  assert.equal(res.mode, "dual-verified");
  assert.equal(res.isReconciled, true);
  assert.equal(res.conversion.to, "INR");
  assert.equal(res.conversion.total, 880);
  assert.equal(res.items[0].converted_line_total, 800);
});

test("analyzeBillDocument falls back to Tesseract + qwen2.5:3b when vision model missing", async () => {
  const res = await analyzeBillDocument({
    ocrText: "Book $20\nTotal $20",
    imageDataUrl: "data:image/jpeg;base64,BBBB",
    checkAvailabilityFn: async () => ({
      online: true,
      textModel: { available: true, name: "qwen2.5:3b", matchedTag: "qwen2.5:3b" },
      visionModel: { available: false, name: "qwen2.5vl:3b", matchedTag: null }
    }),
    chatFn: async () => ({
      ok: true,
      data: {
        currency: "USD",
        items: [{ name: "Book", qty: 1, unit_price: 20, line_total: 20 }],
        subtotal: 20,
        tax: 0,
        discount: 0,
        total: 20
      }
    })
  });

  assert.equal(res.mode, "text-only-fallback");
  assert.ok(res.warnings.some((w) => w.includes("Vision model")));
});

test("applyBillEdits updates fields and re-reconciles deterministically", () => {
  const initial = {
    currency: "USD",
    items: [{ name: "Item", qty: 2, unit_price: 10, line_total: 25 }],
    subtotal: 25,
    tax: 0,
    discount: 0,
    total: 25
  };

  const edited = applyBillEdits(initial, {
    items: [{ name: "Item", qty: 2, unit_price: 10, line_total: 20 }],
    subtotal: 20,
    total: 20
  });

  assert.equal(edited.isReconciled, true);
  assert.equal(edited.conflicts.length, 0);
  assert.equal(edited.edited, true);
});

test("convertBill + CSV/JSON export include both original and converted values", async () => {
  const bill = {
    currency: "USD",
    items: [{ name: "Tea", qty: 1, unit_price: 5, line_total: 5, expected_line_total: 5, flags: [] }],
    subtotal: 5,
    computedSubtotal: 5,
    tax: 0.5,
    discount: 0,
    total: 5.5,
    computedTotal: 5.5
  };

  const converted = await convertBill(bill, "INR", { storage: mockStorage, fetchFn: mockFetch });
  const csv = exportBillToCSV(converted);
  assert.ok(csv.includes("converted_line_total (INR)"));
  assert.ok(csv.includes("Tea,1,5,5,5,400,"));
  assert.ok(csv.includes("converted_total,440"));

  const json = JSON.parse(exportBillToJSON(converted));
  assert.equal(json.conversion.total, 440);
});
