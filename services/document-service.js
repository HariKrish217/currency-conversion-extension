/**
 * Document / Bill / Invoice / Receipt service (Phase 5).
 *
 * Pipeline:
 * 1. Downscale receipt image (max 1024px) for GTX 1650 4GB VRAM efficiency.
 * 2. Extract structured bill JSON from Tesseract OCR text (qwen2.5:3b).
 * 3. Extract structured bill JSON from image via Ollama vision model (qwen2.5vl:3b),
 *    automatically falling back to text-only mode if vision model is missing.
 * 4. Cross-verify both sources — separately flagging conflicts, missing (null), and unreadable.
 * 5. Run deterministic JS reconciliation (qty * unit_price, subtotal + tax - discount = total).
 * 6. Convert full bill (original + converted values) and export CSV / JSON.
 */

import { chat, checkAvailability, downscaleImageDataUrl } from "./ai-service.js";
import { convertAmount, formatMoney, getTargetCurrency } from "./currency-service.js";
import { reconcileBill } from "../utils/bill-validator.js";
import { preprocessOCRText } from "./ocr-service.js";
import { extractAllPrices } from "../utils/currency-parser.js";

export { reconcileBill };

const BILL_SCHEMA_PROMPT =
  'Extract bill/receipt fields into compact JSON ONLY. Use null for missing fields (do NOT guess or calculate totals). Schema: {"currency":"USD|INR|EUR|...|null","items":[{"name":"str","qty":1,"unit_price":10.0,"line_total":10.0,"unreadable":false}],"subtotal":null,"tax":null,"discount":null,"total":null,"unreadableFields":[]}';

const TOLERANCE = 0.02;

function toNullableNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function normalizeBillShape(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      currency: null,
      items: [],
      subtotal: null,
      tax: null,
      discount: null,
      total: null,
      unreadableFields: []
    };
  }

  const items = Array.isArray(raw.items)
    ? raw.items.map((item) => ({
        name: typeof item?.name === "string" && item.name.trim() ? item.name.trim() : null,
        qty: toNullableNumber(item?.qty),
        unit_price: toNullableNumber(item?.unit_price),
        line_total: toNullableNumber(item?.line_total),
        unreadable: Boolean(item?.unreadable)
      }))
    : [];

  return {
    currency: typeof raw.currency === "string" && raw.currency.trim()
      ? raw.currency.trim().toUpperCase()
      : null,
    items,
    subtotal: toNullableNumber(raw.subtotal),
    tax: toNullableNumber(raw.tax),
    discount: toNullableNumber(raw.discount),
    total: toNullableNumber(raw.total),
    unreadableFields: Array.isArray(raw.unreadableFields)
      ? raw.unreadableFields.map(String)
      : []
  };
}

/**
 * Deterministic fallback bill extractor when both AI models are unavailable.
 * Extracts visible prices from OCR text without fabricating structure.
 *
 * @param {string} ocrText
 */
export function parseBillFromOCRTextFallback(ocrText) {
  const cleaned = preprocessOCRText(ocrText || "");
  const prices = extractAllPrices(cleaned);
  const currency = prices[0]?.from || null;
  const total = prices.length > 0 ? prices[prices.length - 1].amount : null;

  return {
    currency,
    items: prices.map((p, idx) => ({
      name: `Detected item #${idx + 1} (${p.raw})`,
      qty: null,
      unit_price: null,
      line_total: p.amount,
      unreadable: false
    })),
    subtotal: null,
    tax: null,
    discount: null,
    total,
    unreadableFields: []
  };
}

/**
 * Cross-verifies OCR-extracted bill and Vision-extracted bill.
 * Separately flags:
 * - sourceConflicts: fields read differently by OCR vs Vision
 * - merged bill with deterministic missing/unreadable metadata
 *
 * @param {object | null} ocrBill
 * @param {object | null} visionBill
 */
export function crossVerifyBillSources(ocrBill, visionBill) {
  if (!visionBill) {
    return {
      merged: normalizeBillShape(ocrBill),
      sourceConflicts: [],
      mode: "text-only-fallback"
    };
  }
  if (!ocrBill) {
    return {
      merged: normalizeBillShape(visionBill),
      sourceConflicts: [],
      mode: "vision-only"
    };
  }

  const ocr = normalizeBillShape(ocrBill);
  const vis = normalizeBillShape(visionBill);
  const sourceConflicts = [];

  // Compare scalar currency field
  let currency = vis.currency ?? ocr.currency;
  if (ocr.currency && vis.currency && ocr.currency !== vis.currency) {
    sourceConflicts.push({
      field: "currency",
      ocrValue: ocr.currency,
      visionValue: vis.currency,
      message: `Currency conflict: OCR read "${ocr.currency}", Vision read "${vis.currency}".`
    });
  }

  // Compare numeric summary fields
  const pickNumeric = (field) => {
    const o = ocr[field];
    const v = vis[field];
    if (o !== null && v !== null && Math.abs(o - v) > TOLERANCE) {
      sourceConflicts.push({
        field,
        ocrValue: o,
        visionValue: v,
        message: `${field} conflict: OCR read ${o}, Vision read ${v}.`
      });
    }
    return v !== null ? v : o;
  };

  const subtotal = pickNumeric("subtotal");
  const tax = pickNumeric("tax");
  const discount = pickNumeric("discount");
  const total = pickNumeric("total");

  // Align items by index and flag mismatches
  const maxItems = Math.max(ocr.items.length, vis.items.length);
  const items = [];
  for (let i = 0; i < maxItems; i++) {
    const oItem = ocr.items[i] || null;
    const vItem = vis.items[i] || null;

    if (oItem && vItem) {
      if (
        oItem.line_total !== null &&
        vItem.line_total !== null &&
        Math.abs(oItem.line_total - vItem.line_total) > TOLERANCE
      ) {
        sourceConflicts.push({
          field: `items[${i}].line_total`,
          ocrValue: oItem.line_total,
          visionValue: vItem.line_total,
          message: `Item #${i + 1} line_total conflict: OCR read ${oItem.line_total}, Vision read ${vItem.line_total}.`
        });
      }

      items.push({
        name: vItem.name ?? oItem.name,
        qty: vItem.qty ?? oItem.qty,
        unit_price: vItem.unit_price ?? oItem.unit_price,
        line_total: vItem.line_total ?? oItem.line_total,
        unreadable: Boolean(vItem.unreadable || oItem.unreadable)
      });
    } else {
      items.push(vItem || oItem);
    }
  }

  const unreadableFields = Array.from(
    new Set([...ocr.unreadableFields, ...vis.unreadableFields])
  );

  return {
    merged: {
      currency,
      items,
      subtotal,
      tax,
      discount,
      total,
      unreadableFields
    },
    sourceConflicts,
    mode: "dual-verified"
  };
}

/**
 * Extracts and cross-verifies a bill/invoice/receipt using:
 * - Tesseract OCR text + qwen2.5:3b
 * - Optional downscaled receipt image + qwen2.5vl:3b
 * Sequential calls ensure only one 3B model loads in 4GB VRAM at a time.
 *
 * @param {{
 *   ocrText?: string,
 *   imageDataUrl?: string | null,
 *   targetCurrency?: string,
 *   chatFn?: typeof chat,
 *   checkAvailabilityFn?: typeof checkAvailability,
 *   downscaleFn?: typeof downscaleImageDataUrl,
 *   rateOptions?: object
 * }} params
 */
export async function analyzeBillDocument(params) {
  const ocrText = String(params?.ocrText || "").trim();
  const imageDataUrl = params?.imageDataUrl || null;
  const chatFn = params?.chatFn || chat;
  const checkAvailabilityFn = params?.checkAvailabilityFn || checkAvailability;
  const downscaleFn = params?.downscaleFn || downscaleImageDataUrl;
  const warnings = [];

  const availability = await checkAvailabilityFn();
  const cleanedOCR = preprocessOCRText(ocrText);

  let ocrBill = null;
  let visionBill = null;

  // Step 1: Parse OCR text with text model (qwen2.5:3b)
  if (cleanedOCR) {
    if (availability.textModel?.available) {
      try {
        const res = await chatFn({
          model: availability.textModel.matchedTag || availability.textModel.name,
          numPredict: 600,
          json: true,
          system: BILL_SCHEMA_PROMPT,
          prompt: `OCR text:\n${cleanedOCR.slice(0, 2000)}`
        });
        ocrBill = normalizeBillShape(res?.data);
      } catch (err) {
        warnings.push(`Text model extraction failed (${err.message}); used deterministic parser.`);
        ocrBill = parseBillFromOCRTextFallback(cleanedOCR);
      }
    } else {
      warnings.push("Text model unavailable; used deterministic OCR price parser.");
      ocrBill = parseBillFromOCRTextFallback(cleanedOCR);
    }
  }

  // Step 2: Cross-verify with vision model (qwen2.5vl:3b) using downscaled image
  if (imageDataUrl && availability.visionModel?.available) {
    try {
      const scaled = await downscaleFn(imageDataUrl, 1024, 0.82);
      const res = await chatFn({
        model: availability.visionModel.matchedTag || availability.visionModel.name,
        images: [scaled],
        numPredict: 650,
        json: true,
        system: BILL_SCHEMA_PROMPT,
        prompt: "Read this receipt/invoice image and extract the JSON fields."
      });
      visionBill = normalizeBillShape(res?.data);
    } catch (err) {
      warnings.push(`Vision model extraction failed (${err.message}); fell back to Tesseract + text model.`);
    }
  } else if (imageDataUrl && !availability.visionModel?.available) {
    warnings.push("Vision model (qwen2.5vl:3b) not available; fell back to Tesseract + text model.");
  }

  // Step 3: Cross-verify sources
  const verified = crossVerifyBillSources(ocrBill, visionBill);

  // Step 4: Deterministic JS reconciliation
  const reconciled = reconcileBill(verified.merged);

  // Combine math conflicts & source OCR-vs-Vision conflicts
  const result = {
    ...reconciled,
    mode: verified.mode,
    sourceConflicts: verified.sourceConflicts,
    allConflicts: [...verified.sourceConflicts, ...reconciled.conflicts],
    isReconciled:
      verified.sourceConflicts.length === 0 && reconciled.isReconciled,
    warnings
  };

  // Step 5: Optional full-bill conversion if targetCurrency requested
  if (params?.targetCurrency && result.currency) {
    return convertBill(result, params.targetCurrency, params.rateOptions || {});
  }

  return result;
}

/**
 * Applies manual user edits to a bill and re-runs deterministic reconciliation.
 *
 * @param {object} bill
 * @param {object} edits
 */
export function applyBillEdits(bill, edits) {
  const updated = normalizeBillShape({
    ...bill,
    ...edits,
    items: Array.isArray(edits?.items) ? edits.items : bill?.items
  });

  const reconciled = reconcileBill(updated);
  return {
    ...reconciled,
    mode: bill?.mode || "manual-edited",
    sourceConflicts: [], // Manual edit resolves prior source conflicts
    allConflicts: reconciled.conflicts,
    warnings: bill?.warnings || [],
    edited: true
  };
}

/**
 * Converts a full reconciled bill (original + converted values for every line and total).
 * All math is performed deterministically in JS.
 *
 * @param {object} bill
 * @param {string} [targetCurrency]
 * @param {object} [rateOptions]
 */
export async function convertBill(bill, targetCurrency, rateOptions = {}) {
  const from = String(bill?.currency || "").toUpperCase();
  const to = String(targetCurrency || (await getTargetCurrency())).toUpperCase();

  if (!from) {
    throw new Error("Bill currency is missing. Please select the source currency manually.");
  }

  const rateSample = await convertAmount(1, from, to, rateOptions);
  const rate = rateSample.rate;
  const round2 = (v) => (v === null || v === undefined ? null : Math.round(v * rate * 100) / 100);

  const items = (bill?.items || []).map((item) => {
    const convertedUnit = round2(item.unit_price);
    const convertedLine = round2(item.line_total);
    return {
      ...item,
      converted_unit_price: convertedUnit,
      converted_line_total: convertedLine,
      formatted_converted_line_total:
        convertedLine !== null ? formatMoney(convertedLine, to) : null
    };
  });

  const convertedSubtotal = round2(bill?.subtotal);
  const convertedTax = round2(bill?.tax);
  const convertedDiscount = round2(bill?.discount);
  const convertedTotal = round2(bill?.total);

  return {
    ...bill,
    items,
    conversion: {
      from,
      to,
      rate,
      stale: rateSample.stale,
      warning: rateSample.warning || null,
      subtotal: convertedSubtotal,
      tax: convertedTax,
      discount: convertedDiscount,
      total: convertedTotal,
      formattedTotal: convertedTotal !== null ? formatMoney(convertedTotal, to) : null
    }
  };
}

/**
 * Exports a reconciled (and optionally converted) bill object to JSON string.
 *
 * @param {object} bill
 * @returns {string}
 */
export function exportBillToJSON(bill) {
  return JSON.stringify(bill, null, 2);
}

/**
 * Exports a reconciled (and optionally converted) bill's line items and totals to CSV string.
 *
 * @param {object} bill
 * @returns {string}
 */
export function exportBillToCSV(bill) {
  const escapeCsv = (val) => {
    const str = val === null || val === undefined ? "" : String(val);
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const hasConversion = Boolean(bill?.conversion);
  const headers = hasConversion
    ? [
        "name",
        "qty",
        "unit_price",
        "line_total",
        "expected_line_total",
        `converted_line_total (${bill.conversion.to})`,
        "flags"
      ]
    : ["name", "qty", "unit_price", "line_total", "expected_line_total", "flags"];

  const rows = [headers];

  for (const item of bill?.items || []) {
    const row = [
      item.name ?? "",
      item.qty ?? "",
      item.unit_price ?? "",
      item.line_total ?? "",
      item.expected_line_total ?? ""
    ];
    if (hasConversion) {
      row.push(item.converted_line_total ?? "");
    }
    row.push(Array.isArray(item.flags) ? item.flags.join("|") : "");
    rows.push(row);
  }

  rows.push([]);
  rows.push([
    "subtotal",
    bill?.subtotal ?? "",
    "computed_subtotal",
    bill?.computedSubtotal ?? "",
    ...(hasConversion ? ["converted_subtotal", bill.conversion.subtotal ?? ""] : [])
  ]);
  rows.push([
    "tax",
    bill?.tax ?? "",
    ...(hasConversion ? ["", "", "converted_tax", bill.conversion.tax ?? ""] : [])
  ]);
  rows.push([
    "discount",
    bill?.discount ?? "",
    ...(hasConversion ? ["", "", "converted_discount", bill.conversion.discount ?? ""] : [])
  ]);
  rows.push([
    "total",
    bill?.total ?? "",
    "computed_total",
    bill?.computedTotal ?? "",
    ...(hasConversion ? ["converted_total", bill.conversion.total ?? ""] : [])
  ]);

  return rows.map((row) => row.map(escapeCsv).join(",")).join("\n");
}
