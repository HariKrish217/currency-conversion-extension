/**
 * Document / Bill / Invoice / Receipt service (Phase 2 foundation).
 * Phase 5 will wire dual-source cross-verification (Tesseract.js + qwen2.5vl:3b)
 * with automatic fallback to Tesseract + qwen2.5:3b when vision model is missing.
 */

import { reconcileBill } from "../utils/bill-validator.js";

export { reconcileBill };

/**
 * Exports a reconciled bill object to JSON string.
 *
 * @param {object} bill
 * @returns {string}
 */
export function exportBillToJSON(bill) {
  return JSON.stringify(bill, null, 2);
}

/**
 * Exports a reconciled bill's line items and totals to CSV string.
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

  const rows = [
    ["name", "qty", "unit_price", "line_total", "expected_line_total", "flags"]
  ];

  for (const item of bill?.items || []) {
    rows.push([
      item.name ?? "",
      item.qty ?? "",
      item.unit_price ?? "",
      item.line_total ?? "",
      item.expected_line_total ?? "",
      Array.isArray(item.flags) ? item.flags.join("|") : ""
    ]);
  }

  rows.push([]);
  rows.push(["subtotal", bill?.subtotal ?? "", "computed_subtotal", bill?.computedSubtotal ?? ""]);
  rows.push(["tax", bill?.tax ?? ""]);
  rows.push(["discount", bill?.discount ?? ""]);
  rows.push(["total", bill?.total ?? "", "computed_total", bill?.computedTotal ?? ""]);

  return rows.map((row) => row.map(escapeCsv).join(",")).join("\n");
}
