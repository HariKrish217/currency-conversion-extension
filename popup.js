// Smart Currency AI — Popup Controller (Phase 6)

const picker = document.getElementById("currency-picker");
const aiStatusPill = document.getElementById("ai-status-pill");
const aiStatusLabel = document.getElementById("ai-status-label");

// Tabs
const tabs = document.querySelectorAll(".tab");
const panels = document.querySelectorAll(".tab-panel");
tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    tabs.forEach((t) => {
      t.classList.remove("active");
      t.setAttribute("aria-selected", "false");
    });
    panels.forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    tab.setAttribute("aria-selected", "true");
    document.getElementById(`tab-${tab.dataset.tab}`)?.classList.add("active");
  });
});

// Open settings page from status pill
aiStatusPill.addEventListener("click", () => {
  if (chrome.runtime.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
});

// Load & save default target currency
chrome.storage.sync.get(["targetCurrency"], (data) => {
  picker.value = data.targetCurrency || "USD";
});

picker.addEventListener("change", () => {
  chrome.storage.sync.set({ targetCurrency: picker.value });
});

// Check Ollama dual-model status
function refreshAIStatus() {
  chrome.runtime.sendMessage({ type: "GET_AI_STATUS" }, (res) => {
    aiStatusPill.classList.remove("ok", "warn", "err");
    if (chrome.runtime.lastError || !res?.ok || !res.status?.online || res.status?.corsError) {
      aiStatusPill.classList.add("err");
      aiStatusLabel.textContent = res?.status?.corsError ? "CORS" : "Offline";
      return;
    }
    if (res.status.mode === "dual") {
      aiStatusPill.classList.add("ok");
      aiStatusLabel.textContent = "Dual AI";
    } else if (res.status.mode === "text-only") {
      aiStatusPill.classList.add("warn");
      aiStatusLabel.textContent = "Text AI";
    } else {
      aiStatusPill.classList.add("warn");
      aiStatusLabel.textContent = "No models";
    }
  });
}
refreshAIStatus();

// ===================================================
// TAB 1: QUICK CONVERT + AMBIGUITY OVERRIDE + HISTORY
// ===================================================
const quickInput = document.getElementById("quick-input");
const quickBtn = document.getElementById("quick-btn");
const quickResult = document.getElementById("quick-result");
const quickAmbiguityBox = document.getElementById("quick-ambiguity-box");
const quickConfBadge = document.getElementById("quick-conf-badge");
const quickOverrideSelect = document.getElementById("quick-override-select");
const quickReason = document.getElementById("quick-reason");
const historyList = document.getElementById("history-list");
const historyClearBtn = document.getElementById("history-clear-btn");

let lastQuickContext = null;

function renderHistory(items) {
  historyList.innerHTML = "";
  if (!Array.isArray(items) || items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "helper";
    empty.textContent = "No conversions yet.";
    historyList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "history-item";

    const pair = document.createElement("span");
    pair.className = "history-pair";
    pair.textContent = `${item.input} = ${item.output}`;

    const meta = document.createElement("span");
    meta.className = "history-meta";
    meta.textContent = item.from ? `${item.from}→${item.to}` : (item.source || "");

    row.appendChild(pair);
    row.appendChild(meta);
    historyList.appendChild(row);
  }
}

function loadHistory() {
  chrome.runtime.sendMessage({ type: "GET_CONVERSION_HISTORY" }, (res) => {
    if (!chrome.runtime.lastError && res?.ok) {
      renderHistory(res.history);
    }
  });
}

historyClearBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "CLEAR_CONVERSION_HISTORY" }, () => {
    renderHistory([]);
  });
});

function renderAmbiguity(detection, amount) {
  if (!detection?.ambiguous) {
    quickAmbiguityBox.classList.add("hidden");
    return;
  }
  quickAmbiguityBox.classList.remove("hidden");
  const pct = Math.round((detection.confidence ?? 0) * 100);
  quickConfBadge.textContent = `${detection.detectedCurrency} · ${pct}% conf`;
  quickReason.textContent = detection.reason || "";

  quickOverrideSelect.innerHTML = "";
  const codes = Array.isArray(detection.possibleCodes) && detection.possibleCodes.length > 0
    ? detection.possibleCodes
    : [detection.detectedCurrency];
  for (const code of codes) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = code;
    if (code === detection.detectedCurrency) opt.selected = true;
    quickOverrideSelect.appendChild(opt);
  }

  lastQuickContext = { detection, amount };
}

quickOverrideSelect.addEventListener("change", () => {
  if (!lastQuickContext) return;
  const overrideCode = quickOverrideSelect.value;
  chrome.runtime.sendMessage(
    {
      type: "CONVERT_WITH_OVERRIDE",
      detection: lastQuickContext.detection,
      amount: lastQuickContext.amount,
      overrideCode,
      to: picker.value
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) return;
      quickResult.textContent = `${quickInput.value.trim()} (${overrideCode}) = ${res.conversion.formatted}`;
      renderAmbiguity(res.detection, lastQuickContext.amount);
    }
  );
});

function runQuickConvert() {
  const text = quickInput.value.trim();
  if (!text) return;
  quickResult.classList.remove("hidden");
  quickResult.textContent = "Converting…";
  quickAmbiguityBox.classList.add("hidden");

  chrome.runtime.sendMessage(
    { type: "PARSE_QUICK_CONVERT", text, targetCurrency: picker.value },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        quickResult.textContent = res?.error || "Could not convert value.";
        return;
      }
      const staleNote = res.conversion.stale ? " (cached)" : "";
      quickResult.textContent = `${res.parsed.raw} = ${res.conversion.formatted}${staleNote}`;
      renderAmbiguity(res.detection, res.parsed.amount);
      loadHistory();
    }
  );
}

quickBtn.addEventListener("click", runQuickConvert);
quickInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") runQuickConvert();
});

loadHistory();

// ===================================================
// TAB 2: NATURAL-LANGUAGE ASSISTANT
// ===================================================
const assistantInput = document.getElementById("assistant-input");
const assistantBtn = document.getElementById("assistant-btn");
const assistantResult = document.getElementById("assistant-result");

function runAssistant() {
  const query = assistantInput.value.trim();
  if (!query) return;
  assistantResult.classList.remove("hidden");
  assistantResult.textContent = "Thinking…";

  chrome.runtime.sendMessage(
    { type: "ASSISTANT_QUERY", query, targetCurrency: picker.value },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        assistantResult.textContent = res?.error || "Query failed.";
        return;
      }
      const tag = res.source === "ai" ? "Ollama AI" : "Parser fallback";
      assistantResult.textContent = `${res.summary}\n(${res.intent} · ${tag})`;
    }
  );
}

assistantBtn.addEventListener("click", runAssistant);
assistantInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") runAssistant();
});

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    assistantInput.value = chip.dataset.q || "";
    runAssistant();
  });
});

// ===================================================
// TAB 3: INTELLIGENT OCR REVIEW
// ===================================================
const ocrInput = document.getElementById("ocr-input");
const ocrAnalyzeBtn = document.getElementById("ocr-analyze-btn");
const ocrWarning = document.getElementById("ocr-warning");
const ocrChangesContainer = document.getElementById("ocr-changes-container");
const ocrChangesList = document.getElementById("ocr-changes-list");
const ocrApplyBtn = document.getElementById("ocr-apply-btn");
const ocrFinalBox = document.getElementById("ocr-final-box");

let currentOCRBase = "";
let currentOCRChanges = [];
let ocrDecisions = {};

ocrAnalyzeBtn.addEventListener("click", () => {
  const text = ocrInput.value.trim();
  if (!text) return;

  ocrWarning.classList.add("hidden");
  ocrFinalBox.classList.add("hidden");
  ocrChangesList.innerHTML = "";
  ocrAnalyzeBtn.textContent = "Analyzing…";
  ocrAnalyzeBtn.disabled = true;

  chrome.runtime.sendMessage({ type: "CORRECT_OCR_AI", text }, (res) => {
    ocrAnalyzeBtn.textContent = "Analyze & suggest fixes";
    ocrAnalyzeBtn.disabled = false;

    if (chrome.runtime.lastError || !res?.ok) {
      ocrWarning.textContent = res?.error || "OCR correction failed.";
      ocrWarning.classList.remove("hidden");
      return;
    }

    const r = res.result;
    currentOCRBase = r.original;
    currentOCRChanges = r.changes || [];
    ocrDecisions = {};

    if (r.warning) {
      ocrWarning.textContent = r.warning;
      ocrWarning.classList.remove("hidden");
    }

    ocrChangesContainer.classList.remove("hidden");
    if (currentOCRChanges.length === 0) {
      ocrChangesList.innerHTML = '<div class="helper">No corrections needed.</div>';
      return;
    }

    for (const chg of currentOCRChanges) {
      ocrDecisions[chg.id] = chg.numericChanged ? "rejected" : "accepted";

      const row = document.createElement("div");
      row.className = "change-item";

      const diff = document.createElement("div");
      diff.className = "change-diff";
      diff.innerHTML = `<span class="old-val"></span> → <span class="new-val"></span>`;
      diff.querySelector(".old-val").textContent = chg.original;
      diff.querySelector(".new-val").textContent = chg.corrected;

      const reason = document.createElement("div");
      reason.className = "change-reason";
      reason.textContent = chg.numericChanged ? `⚠ ${chg.reason}` : chg.reason;

      const actions = document.createElement("div");
      actions.className = "change-actions";

      const accBtn = document.createElement("button");
      accBtn.type = "button";
      accBtn.className = "toggle-btn";
      accBtn.textContent = "Accept";

      const rejBtn = document.createElement("button");
      rejBtn.type = "button";
      rejBtn.className = "toggle-btn";
      rejBtn.textContent = "Reject";

      const syncButtons = () => {
        const dec = ocrDecisions[chg.id];
        accBtn.classList.toggle("selected-accept", dec === "accepted");
        rejBtn.classList.toggle("selected-reject", dec === "rejected");
      };
      syncButtons();

      accBtn.addEventListener("click", () => {
        ocrDecisions[chg.id] = "accepted";
        syncButtons();
      });
      rejBtn.addEventListener("click", () => {
        ocrDecisions[chg.id] = "rejected";
        syncButtons();
      });

      actions.appendChild(accBtn);
      actions.appendChild(rejBtn);
      row.appendChild(diff);
      row.appendChild(reason);
      row.appendChild(actions);
      ocrChangesList.appendChild(row);
    }
  });
});

ocrApplyBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage(
    {
      type: "APPLY_OCR_CHANGES",
      baseText: currentOCRBase,
      changes: currentOCRChanges,
      decisions: ocrDecisions
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) return;
      ocrFinalBox.textContent = res.text;
      ocrFinalBox.classList.remove("hidden");
    }
  );
});

// ===================================================
// TAB 4: BILL / RECEIPT VERIFIER
// ===================================================
const billOCRInput = document.getElementById("bill-ocr-input");
const billImageInput = document.getElementById("bill-image-input");
const billAnalyzeBtn = document.getElementById("bill-analyze-btn");
const billOutput = document.getElementById("bill-output");
const billModeBadge = document.getElementById("bill-mode-badge");
const billReconBadge = document.getElementById("bill-recon-badge");
const billFlags = document.getElementById("bill-flags");
const billCurrency = document.getElementById("bill-currency");
const billSubtotal = document.getElementById("bill-subtotal");
const billTax = document.getElementById("bill-tax");
const billDiscount = document.getElementById("bill-discount");
const billTotal = document.getElementById("bill-total");
const billConvResult = document.getElementById("bill-conversion-result");
const billRecalcBtn = document.getElementById("bill-recalc-btn");
const billCsvBtn = document.getElementById("bill-csv-btn");
const billJsonBtn = document.getElementById("bill-json-btn");
const billItemsBody = document.getElementById("bill-items-body");
const billConvCol = document.getElementById("bill-conv-col");
const billAddItemBtn = document.getElementById("bill-add-item-btn");

let currentBill = null;

function createItemRow(item, showConv) {
  const tr = document.createElement("tr");
  if (Array.isArray(item.flags) && item.flags.includes("conflict")) {
    tr.classList.add("row-conflict");
  }

  const makeInput = (cls, type, val) => {
    const td = document.createElement("td");
    const input = document.createElement("input");
    input.type = type;
    input.className = `cell-input ${cls}`;
    if (type === "number") input.step = "0.01";
    input.value = val ?? "";
    td.appendChild(input);
    tr.appendChild(td);
    return input;
  };

  makeInput("name", "text", item.name ?? "");
  makeInput("qty", "number", item.qty ?? "");
  makeInput("unit", "number", item.unit_price ?? "");
  makeInput("total", "number", item.line_total ?? "");

  if (showConv) {
    const td = document.createElement("td");
    td.className = "conv-cell";
    td.textContent = item.converted_line_total ?? "—";
    tr.appendChild(td);
  }

  return tr;
}

function collectEditedItems() {
  const rows = Array.from(billItemsBody.querySelectorAll("tr"));
  const parseOrNull = (v) => (v === "" ? null : Number(v));
  return rows.map((tr) => ({
    name: tr.querySelector(".name")?.value.trim() || null,
    qty: parseOrNull(tr.querySelector(".qty")?.value ?? ""),
    unit_price: parseOrNull(tr.querySelector(".unit")?.value ?? ""),
    line_total: parseOrNull(tr.querySelector(".total")?.value ?? ""),
    unreadable: false
  }));
}

billAddItemBtn.addEventListener("click", () => {
  const showConv = Boolean(currentBill?.conversion);
  billItemsBody.appendChild(
    createItemRow({ name: "", qty: 1, unit_price: "", line_total: "" }, showConv)
  );
});

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

function renderBill(bill) {
  currentBill = bill;
  billOutput.classList.remove("hidden");

  billModeBadge.textContent = bill.mode || "verified";
  billReconBadge.className = "mini-badge " + (bill.isReconciled ? "ok" : "warn");
  billReconBadge.textContent = bill.isReconciled ? "Reconciled" : "Review flags";

  billCurrency.value = bill.currency || "";
  billSubtotal.value = bill.subtotal ?? "";
  billTax.value = bill.tax ?? "";
  billDiscount.value = bill.discount ?? "";
  billTotal.value = bill.total ?? "";

  billFlags.innerHTML = "";
  const conflicts = bill.allConflicts || bill.conflicts || [];
  for (const c of conflicts) {
    const el = document.createElement("div");
    el.className = "flag-conflict";
    el.textContent = `Conflict: ${c.message}`;
    billFlags.appendChild(el);
  }
  if (Array.isArray(bill.missing) && bill.missing.length > 0) {
    const el = document.createElement("div");
    el.className = "flag-missing";
    el.textContent = `Missing: ${bill.missing.join(", ")}`;
    billFlags.appendChild(el);
  }
  if (Array.isArray(bill.unreadable) && bill.unreadable.length > 0) {
    const el = document.createElement("div");
    el.className = "flag-unreadable";
    el.textContent = `Unreadable: ${bill.unreadable.join(", ")}`;
    billFlags.appendChild(el);
  }
  if (Array.isArray(bill.warnings)) {
    for (const w of bill.warnings) {
      const el = document.createElement("div");
      el.className = "flag-unreadable";
      el.textContent = w;
      billFlags.appendChild(el);
    }
  }

  const showConv = Boolean(bill.conversion);
  billConvCol.classList.toggle("hidden", !showConv);
  billItemsBody.innerHTML = "";
  for (const item of bill.items || []) {
    billItemsBody.appendChild(createItemRow(item, showConv));
  }

  if (bill.conversion?.formattedTotal) {
    billConvResult.textContent = `Converted total (${bill.conversion.from} → ${bill.conversion.to}): ${bill.conversion.formattedTotal}`;
    billConvResult.classList.remove("hidden");
  } else {
    billConvResult.classList.add("hidden");
  }
}

billAnalyzeBtn.addEventListener("click", async () => {
  const ocrText = billOCRInput.value.trim();
  const file = billImageInput.files?.[0];
  let imageDataUrl = null;
  if (file) {
    imageDataUrl = await readFileAsDataUrl(file);
  }
  if (!ocrText && !imageDataUrl) return;

  billAnalyzeBtn.textContent = "Verifying…";
  billAnalyzeBtn.disabled = true;

  chrome.runtime.sendMessage(
    {
      type: "ANALYZE_BILL",
      ocrText,
      imageDataUrl,
      targetCurrency: picker.value
    },
    (res) => {
      billAnalyzeBtn.textContent = "Verify bill";
      billAnalyzeBtn.disabled = false;
      if (chrome.runtime.lastError || !res?.ok) {
        billOutput.classList.remove("hidden");
        billFlags.textContent = res?.error || "Bill analysis failed.";
        return;
      }
      renderBill(res.bill);
    }
  );
});

billRecalcBtn.addEventListener("click", () => {
  if (!currentBill) return;
  const parseOrNull = (v) => (v === "" ? null : Number(v));

  chrome.runtime.sendMessage(
    {
      type: "EDIT_BILL",
      bill: currentBill,
      edits: {
        currency: billCurrency.value.trim().toUpperCase() || null,
        items: collectEditedItems(),
        subtotal: parseOrNull(billSubtotal.value),
        tax: parseOrNull(billTax.value),
        discount: parseOrNull(billDiscount.value),
        total: parseOrNull(billTotal.value)
      }
    },
    (editRes) => {
      if (chrome.runtime.lastError || !editRes?.ok) return;
      chrome.runtime.sendMessage(
        { type: "CONVERT_BILL", bill: editRes.bill, targetCurrency: picker.value },
        (convRes) => {
          if (chrome.runtime.lastError || !convRes?.ok) {
            renderBill(editRes.bill);
            return;
          }
          renderBill(convRes.bill);
        }
      );
    }
  );
});

function downloadText(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCurrentBill(format) {
  if (!currentBill) return;
  chrome.runtime.sendMessage({ type: "EXPORT_BILL", bill: currentBill, format }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) return;
    const ext = format === "csv" ? "csv" : "json";
    const mime = format === "csv" ? "text/csv" : "application/json";
    downloadText(`smart-currency-bill.${ext}`, res.content, mime);
  });
}

billCsvBtn.addEventListener("click", () => exportCurrentBill("csv"));
billJsonBtn.addEventListener("click", () => exportCurrentBill("json"));
