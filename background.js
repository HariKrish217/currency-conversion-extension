/**
 * Smart Currency AI — MV3 ES Module Service Worker (Phase 2)
 *
 * Delegates all logic to modular services:
 * - services/ai-service.js (local Ollama connectivity & dual-model detection)
 * - services/currency-service.js (conversion & multi-price formatting)
 * - services/exchange-rate-service.js (30-min cache + stale-cache fallback)
 * - services/ocr-service.js (comma-safe OCR cleanup & number repair)
 */

import { checkAvailability } from "./services/ai-service.js";
import { runCurrencyAssistant } from "./services/assistant-service.js";
import {
  analyzeBillDocument,
  applyBillEdits,
  convertBill,
  exportBillToCSV,
  exportBillToJSON
} from "./services/document-service.js";
import {
  applyManualCurrencyOverride,
  convertAmount,
  convertMultiplePrices,
  convertTextSelection,
  detectCurrencyContext,
  formatMoney,
  getTargetCurrency
} from "./services/currency-service.js";
import {
  applyOCRChanges,
  correctOCRWithAI,
  extractPricesFromOCR
} from "./services/ocr-service.js";
import { extractAllPrices, parseCurrency } from "./utils/currency-parser.js";

const HISTORY_KEY = "conversion_history";
const MAX_HISTORY_ITEMS = 10;

async function recordHistory(entry) {
  try {
    const stored = await chrome.storage.local.get(HISTORY_KEY);
    const list = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
    const next = [
      { ...entry, timestamp: Date.now() },
      ...list
    ].slice(0, MAX_HISTORY_ITEMS);
    await chrome.storage.local.set({ [HISTORY_KEY]: next });
    return next;
  } catch {
    return [];
  }
}

// ===================================================
// EXTENSION INSTALLATION
// ===================================================

chrome.runtime.onInstalled.addListener(() => {
  console.log("Smart Currency AI service worker installed/updated");

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tesseract-ocr",
      title: "Extract & Convert Price (Tesseract OCR)",
      contexts: ["image"]
    });

    // Phase 4: Opt-in context menu for multi-price text blocks
    chrome.contextMenus.create({
      id: "extract-block-prices",
      title: "Smart Currency AI: Extract prices from selection",
      contexts: ["selection"]
    });
  });

  // Check local Ollama status on install (non-blocking)
  void checkAvailability().then((status) => {
    console.log("Ollama initial status:", status);
  });
});

// ===================================================
// DISPLAY RESULT IN CONTENT SCRIPT
// ===================================================

async function ensureContentScript(tabId, includeTesseract = false) {
  const files = includeTesseract
    ? ["tesseract.min.js", "content.js"]
    : ["content.js"];
  await chrome.scripting.executeScript({
    target: { tabId },
    files
  });
}

async function sendToTabWithRetry(tabId, message, includeTesseract = false) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    const msg = err?.message || "";
    if (msg.includes("Receiving end does not exist") || msg.includes("Could not establish connection")) {
      await ensureContentScript(tabId, includeTesseract);
      await chrome.tabs.sendMessage(tabId, message);
      return;
    }
    throw err;
  }
}

async function showResult(tabId, value) {
  if (!tabId) return;

  try {
    await sendToTabWithRetry(tabId, {
      type: "SHOW_POPUP",
      value
    });
  } catch (error) {
    console.error("Unable to display conversion result:", error);
  }
}

// ===================================================
// TEXT SELECTION CONVERSION
// ===================================================

async function handleTextSelection(text) {
  try {
    const result = await convertTextSelection(text);
    if (!result) {
      return { ok: false, message: "No valid currency value found." };
    }

    const suffix = result.stale ? " (cached)" : "";
    const formatted = `${result.formatted}${suffix}`;
    void recordHistory({
      input: result.raw,
      output: formatMoney(result.converted, result.to),
      from: result.from,
      to: result.to,
      source: "selection"
    });
    return { ok: true, formatted };
  } catch (error) {
    console.error("Currency conversion failed:", error);
    return {
      ok: false,
      message: "Unable to convert currency. Check your internet connection and try again."
    };
  }
}

// ===================================================
// OCR MULTI-PRICE CONVERSION
// ===================================================

async function handleOCRText(rawText, tabId) {
  try {
    const { cleanedText, prices } = extractPricesFromOCR(rawText);

    if (prices.length === 0) {
      await showResult(tabId, "No valid price found in image.");
      return;
    }

    console.log("OCR cleaned text:", cleanedText);
    console.log("Detected OCR prices:", prices);

    const target = await getTargetCurrency();
    const converted = await convertMultiplePrices(prices, target);

    const lines = converted.map((item) => {
      if (item.error) {
        return `${item.raw} -> Error (${item.error})`;
      }
      const staleTag = item.stale ? " (cached)" : "";
      return `${item.raw} = ${item.formatted}${staleTag}`;
    });

    await showResult(tabId, lines.join("\n"));
  } catch (error) {
    console.error("OCR conversion failed:", error);
    await showResult(
      tabId,
      "Unable to convert detected prices. Please try again."
    );
  }
}

// ===================================================
// SMART BLOCK EXTRACTION (OPT-IN CONTEXT MENU)
// ===================================================

async function handleBlockExtraction(blockText, tabId) {
  try {
    const prices = extractAllPrices(blockText);
    if (prices.length === 0) {
      await showResult(tabId, "No valid prices found in selection.");
      return { ok: true, results: [] };
    }

    const target = await getTargetCurrency();
    const resolvedPrices = [];

    for (const price of prices) {
      const detection = await detectCurrencyContext(price, blockText);
      resolvedPrices.push({
        ...price,
        from: detection.detectedCurrency,
        confidence: detection.confidence,
        reason: detection.reason
      });
    }

    const converted = await convertMultiplePrices(resolvedPrices, target);
    const lines = converted.map((item) => {
      if (item.error) return `${item.raw} -> Error (${item.error})`;
      const staleTag = item.stale ? " (cached)" : "";
      const codeNote = item.ambiguous ? ` [${item.from}]` : "";
      return `${item.raw}${codeNote} = ${item.formatted}${staleTag}`;
    });

    await showResult(tabId, lines.join("\n"));
    return { ok: true, results: converted };
  } catch (error) {
    console.error("Block extraction failed:", error);
    await showResult(tabId, "Unable to extract prices from selection.");
    return { ok: false, error: error.message };
  }
}

// ===================================================
// MESSAGE HANDLING
// ===================================================

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  if (msg.type === "TEXT_SELECTED") {
    handleTextSelection(msg.text)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, message: err.message }));
    return true;
  }

  if (msg.type === "OCR_TEXT") {
    void handleOCRText(msg.text, tabId);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "GET_AI_STATUS" || msg.type === "CHECK_OLLAMA_MODELS" || msg.type === "PING_OLLAMA") {
    checkAvailability(msg.options || {})
      .then((status) => sendResponse({ ok: true, status }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true; // keep message channel open for async response
  }

  // Phase 3: Intelligent OCR correction with per-change diff & numeric guardrails
  if (msg.type === "CORRECT_OCR_AI") {
    correctOCRWithAI(msg.text || "")
      .then((result) => sendResponse({ ok: true, result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 3: Apply user accept/reject decisions to OCR changes
  if (msg.type === "APPLY_OCR_CHANGES") {
    const applied = applyOCRChanges(msg.baseText || "", msg.changes || [], msg.decisions || {});
    sendResponse({ ok: true, text: applied });
    return false;
  }

  // Phase 3: Context-aware currency detection for ambiguous $, ¥, Rs
  if (msg.type === "DETECT_CURRENCY_CONTEXT") {
    detectCurrencyContext(msg.price, msg.contextText || "")
      .then((detection) => sendResponse({ ok: true, detection }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 3: Manual currency override conversion
  if (msg.type === "CONVERT_WITH_OVERRIDE") {
    (async () => {
      const overridden = applyManualCurrencyOverride(msg.detection || {}, msg.overrideCode);
      const target = (msg.to || (await getTargetCurrency())).toUpperCase();
      const conv = await convertAmount(msg.amount, overridden.detectedCurrency, target);
      return {
        detection: overridden,
        conversion: {
          ...conv,
          formatted: formatMoney(conv.converted, target)
        }
      };
    })()
      .then((payload) => sendResponse({ ok: true, ...payload }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 4: Smart webpage block extraction
  if (msg.type === "EXTRACT_BLOCK_PRICES") {
    handleBlockExtraction(msg.text || "", tabId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 4: Natural-language currency assistant
  if (msg.type === "ASSISTANT_QUERY") {
    runCurrencyAssistant(msg.query || "", { defaultTarget: msg.targetCurrency })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 5: Bill / Invoice / Receipt dual-source analysis
  if (msg.type === "ANALYZE_BILL") {
    analyzeBillDocument({
      ocrText: msg.ocrText || "",
      imageDataUrl: msg.imageDataUrl || null,
      targetCurrency: msg.targetCurrency
    })
      .then((bill) => sendResponse({ ok: true, bill }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 5: Manual bill edit + re-reconciliation
  if (msg.type === "EDIT_BILL") {
    try {
      const updated = applyBillEdits(msg.bill || {}, msg.edits || {});
      sendResponse({ ok: true, bill: updated });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
    return false;
  }

  // Phase 5: Full-bill conversion (original + converted)
  if (msg.type === "CONVERT_BILL") {
    convertBill(msg.bill || {}, msg.targetCurrency)
      .then((bill) => sendResponse({ ok: true, bill }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 5: CSV / JSON export
  if (msg.type === "EXPORT_BILL") {
    try {
      const format = String(msg.format || "json").toLowerCase();
      const content =
        format === "csv" ? exportBillToCSV(msg.bill || {}) : exportBillToJSON(msg.bill || {});
      sendResponse({ ok: true, format, content });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
    return false;
  }

  // Phase 8: Quick convert with context-aware ambiguity metadata + history
  if (msg.type === "PARSE_QUICK_CONVERT") {
    (async () => {
      const text = String(msg.text || "").trim();
      const parsed = parseCurrency(text);
      if (!parsed) {
        return { ok: false, error: "No valid price found. Try e.g. $49.99 or ₹2,099." };
      }

      const detection = await detectCurrencyContext(parsed, text);
      const target = (msg.targetCurrency || (await getTargetCurrency())).toUpperCase();
      const conv = await convertAmount(parsed.amount, detection.detectedCurrency, target);
      const formatted = formatMoney(conv.converted, target);

      await recordHistory({
        input: parsed.raw,
        output: formatted,
        from: detection.detectedCurrency,
        to: target,
        source: "popup"
      });

      return {
        ok: true,
        parsed,
        detection,
        conversion: { ...conv, formatted }
      };
    })()
      .then((payload) => sendResponse(payload))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Phase 8: Recent conversion history
  if (msg.type === "GET_CONVERSION_HISTORY") {
    chrome.storage.local
      .get(HISTORY_KEY)
      .then((stored) =>
        sendResponse({ ok: true, history: Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [] })
      )
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === "CLEAR_CONVERSION_HISTORY") {
    chrome.storage.local
      .set({ [HISTORY_KEY]: [] })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === "ADD_CONVERSION_HISTORY" && msg.entry) {
    recordHistory(msg.entry)
      .then((history) => sendResponse({ ok: true, history }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Fallback image fetch for OCR when page CORS blocks content-script fetch
  if (msg.type === "FETCH_IMAGE_BASE64" && msg.url) {
    fetch(msg.url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then(async (blob) => {
        const buf = await blob.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        sendResponse({
          ok: true,
          dataUrl: `data:${blob.type || "image/png"};base64,${btoa(binary)}`
        });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});

// ===================================================
// CONTEXT MENU HANDLING
// ===================================================

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "tesseract-ocr" && tab?.id) {
    sendToTabWithRetry(
      tab.id,
      {
        type: "RUN_TESSERACT",
        imageUrl: info.srcUrl
      },
      true
    ).catch((error) => {
      console.error("Unable to initiate OCR:", error);
    });
  } else if (info.menuItemId === "extract-block-prices" && tab?.id && info.selectionText) {
    void handleBlockExtraction(info.selectionText, tab.id);
  }
});
