/**
 * Deterministic bill/invoice/receipt reconciliation helpers.
 * All arithmetic is performed in JavaScript — never trusted to the LLM.
 * Separately flags: conflicts, missing (null), and unreadable fields.
 */

const ROUNDING_TOLERANCE = 0.02;

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

/**
 * Reconciles a structured bill object deterministically.
 *
 * @param {{
 *   currency?: string | null,
 *   items?: Array<{
 *     name?: string | null,
 *     qty?: number | null,
 *     unit_price?: number | null,
 *     line_total?: number | null,
 *     unreadable?: boolean
 *   }>,
 *   subtotal?: number | null,
 *   tax?: number | null,
 *   discount?: number | null,
 *   total?: number | null,
 *   unreadableFields?: string[]
 * }} bill
 */
export function reconcileBill(bill) {
  const conflicts = [];
  const missing = [];
  const unreadable = Array.isArray(bill?.unreadableFields)
    ? [...bill.unreadableFields]
    : [];

  const items = Array.isArray(bill?.items) ? bill.items : [];
  let computedSubtotal = 0;
  let hasComputedLine = false;

  const validatedItems = items.map((item, idx) => {
    const label = item?.name || `Item #${idx + 1}`;
    const itemFlags = [];

    if (item?.unreadable) {
      unreadable.push(`items[${idx}] (${label})`);
      itemFlags.push("unreadable");
    }

    const qty = isFiniteNum(item?.qty) ? item.qty : null;
    const unitPrice = isFiniteNum(item?.unit_price) ? item.unit_price : null;
    const lineTotal = isFiniteNum(item?.line_total) ? item.line_total : null;

    if (qty === null) missing.push(`items[${idx}].qty`);
    if (unitPrice === null) missing.push(`items[${idx}].unit_price`);
    if (lineTotal === null) missing.push(`items[${idx}].line_total`);

    let expectedLineTotal = null;
    if (qty !== null && unitPrice !== null) {
      expectedLineTotal = round2(qty * unitPrice);
      if (lineTotal !== null && Math.abs(expectedLineTotal - lineTotal) > ROUNDING_TOLERANCE) {
        conflicts.push({
          field: `items[${idx}].line_total`,
          message: `${label}: qty (${qty}) × unit_price (${unitPrice}) = ${expectedLineTotal}, but line_total is ${lineTotal}.`,
          expected: expectedLineTotal,
          actual: lineTotal
        });
        itemFlags.push("conflict");
      }
      computedSubtotal += lineTotal ?? expectedLineTotal;
      hasComputedLine = true;
    } else if (lineTotal !== null) {
      computedSubtotal += lineTotal;
      hasComputedLine = true;
    }

    return {
      ...item,
      qty,
      unit_price: unitPrice,
      line_total: lineTotal,
      expected_line_total: expectedLineTotal,
      flags: itemFlags
    };
  });

  computedSubtotal = hasComputedLine ? round2(computedSubtotal) : null;

  const subtotal = isFiniteNum(bill?.subtotal) ? bill.subtotal : null;
  const tax = isFiniteNum(bill?.tax) ? bill.tax : null;
  const discount = isFiniteNum(bill?.discount) ? bill.discount : null;
  const total = isFiniteNum(bill?.total) ? bill.total : null;

  if (subtotal === null) missing.push("subtotal");
  if (tax === null) missing.push("tax");
  if (discount === null) missing.push("discount");
  if (total === null) missing.push("total");

  if (subtotal !== null && computedSubtotal !== null) {
    if (Math.abs(computedSubtotal - subtotal) > ROUNDING_TOLERANCE) {
      conflicts.push({
        field: "subtotal",
        message: `Sum of line items (${computedSubtotal}) does not match subtotal (${subtotal}).`,
        expected: computedSubtotal,
        actual: subtotal
      });
    }
  }

  const baseSubtotal = subtotal ?? computedSubtotal;
  const computedTotal =
    baseSubtotal !== null
      ? round2(baseSubtotal + (tax ?? 0) - (discount ?? 0))
      : null;

  if (total !== null && computedTotal !== null) {
    if (Math.abs(computedTotal - total) > ROUNDING_TOLERANCE) {
      conflicts.push({
        field: "total",
        message: `Expected total (${computedTotal}) = subtotal (${baseSubtotal}) + tax (${tax ?? 0}) - discount (${discount ?? 0}), but bill states ${total}.`,
        expected: computedTotal,
        actual: total
      });
    }
  }

  return {
    currency: bill?.currency ?? null,
    items: validatedItems,
    subtotal,
    computedSubtotal,
    tax,
    discount,
    total,
    computedTotal,
    conflicts,
    missing,
    unreadable,
    isReconciled: conflicts.length === 0 && unreadable.length === 0
  };
}
