/**
 * Smart Currency AI — Content Script (Phase 4)
 *
 * Smart webpage extraction rules:
 * - On mouseup: ONLY triggers for short, clean single-price selections (no noisy popups on normal text).
 * - Multi-price blocks are extracted via opt-in right-click context menu ("Extract prices from selection").
 * - Toast UI follows the Airbnb design tokens (#FFFFFF, #222222, #DDDDDD, #FF385C, tabular-nums).
 */

const CLEAN_PRICE_REGEX =
  /^(?:(?:US|CA|C|AU|A|SG|S|NZ|HK|MX)\$|CN¥|JP¥|USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW|Rs\.?|[₹$€£¥])\s*\d[\d,]*(?:\.\d{1,2})?(?:\/-)?$|^\d[\d,]*(?:\.\d{1,2})?(?:\/-)?\s*(?:USD|INR|EUR|GBP|JPY|CNY|CAD|AUD|SGD|AED|CHF|NZD|HKD|PKR|LKR|NPR|MXN|KRW)$/i;

const MAX_CLEAN_SELECTION_LENGTH = 40;

/**
 * Strips benign outer punctuation/spaces around a selected price.
 *
 * @param {string} text
 * @returns {string}
 */
function normalizeSelectedPrice(text) {
  return String(text || "")
    .replace(/\u00a0/g, " ")
    .trim()
    .replace(/^[("'[]+|[)"'\].,;:*]+$/g, "")
    .trim();
}

/**
 * Returns true only when the selection is a clean, standalone price value.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isCleanPriceSelection(text) {
  const normalized = normalizeSelectedPrice(text);
  if (!normalized || normalized.length > MAX_CLEAN_SELECTION_LENGTH) return false;
  if (normalized.includes("\n")) return false;
  return CLEAN_PRICE_REGEX.test(normalized);
}

// ---------------------------------------------------------
// DETECT CLEAN PRICE SELECTION ONLY ON MOUSEUP
document.addEventListener("mouseup", () => {
  setTimeout(() => {
    const raw = window.getSelection()?.toString() || "";
    const selected = normalizeSelectedPrice(raw);
    if (!isCleanPriceSelection(selected)) return;

    chrome.runtime
      .sendMessage({
        type: "TEXT_SELECTED",
        text: selected
      })
      .then((res) => {
        if (res && res.formatted) {
          showPopup(res.formatted);
        } else if (res && res.message) {
          showPopup(res.message);
        }
      })
      .catch((error) => {
        console.error("Message communication failed:", error);
      });
  }, 10);
});

// ---------------------------------------------------------
// LISTEN FOR BACKGROUND MESSAGES
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "RUN_TESSERACT") {
    void handleOCR(msg.imageUrl);
  }

  if (msg.type === "SHOW_POPUP") {
    showPopup(msg.value);
  }
});

// ---------------------------------------------------------
// OCR HANDLER
async function handleOCR(imageUrl) {
  showPopup("Scanning image…");

  try {
    const base64 = await imageToBase64(imageUrl);

    const result = await Tesseract.recognize(base64, "eng", {
      logger: (m) => console.log("OCR:", m)
    });

    if (!result || !result.data || !result.data.text) {
      showPopup("Could not read text from image.");
      return;
    }

    const text = result.data.text.trim();
    console.log("OCR Result:", text);

    chrome.runtime.sendMessage({
      type: "OCR_TEXT",
      text
    });
  } catch (err) {
    console.error("OCR Error:", err);
    const reason = err?.message || "unknown error";
    if (/failed to fetch|cors|network|tainted/i.test(reason)) {
      showPopup("OCR blocked by site CORS. Save the image and upload it in the popup's Bill tab.");
    } else {
      showPopup(`OCR failed: ${reason}`);
    }
  }
}

// ---------------------------------------------------------
// Convert IMAGE URL -> BASE64 (with background worker fallback for CORS)
async function imageToBase64(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();

    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Failed to read image blob."));
      reader.readAsDataURL(blob);
    });
  } catch (directErr) {
    const fallback = await chrome.runtime.sendMessage({
      type: "FETCH_IMAGE_BASE64",
      url
    });
    if (fallback?.ok && fallback.dataUrl) {
      return fallback.dataUrl;
    }
    throw directErr;
  }
}

// ---------------------------------------------------------
// Airbnb-styled floating toast UI
function showPopup(text) {
  const existing = document.getElementById("smart-currency-ai-toast");
  if (existing) existing.remove();

  const popup = document.createElement("div");
  popup.id = "smart-currency-ai-toast";

  const lines = String(text || "").split("\n").filter(Boolean);
  const isMultiline = lines.length > 1;

  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    marginBottom: isMultiline ? "8px" : "0"
  });

  const body = document.createElement("div");
  body.textContent = text;
  Object.assign(body.style, {
    whiteSpace: "pre-line",
    fontSize: "14px",
    fontWeight: "600",
    lineHeight: "1.45",
    color: "#222222",
    fontVariantNumeric: "tabular-nums"
  });

  const badge = document.createElement("span");
  badge.textContent = "Smart Currency AI";
  Object.assign(badge.style, {
    fontSize: "11px",
    fontWeight: "600",
    color: "#FF385C",
    letterSpacing: "0.01em"
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Close");
  Object.assign(closeBtn.style, {
    border: "none",
    background: "transparent",
    color: "#6A6A6A",
    fontSize: "16px",
    lineHeight: "1",
    cursor: "pointer",
    padding: "0 2px"
  });
  closeBtn.addEventListener("click", () => popup.remove());

  header.appendChild(badge);
  header.appendChild(closeBtn);
  popup.appendChild(header);
  popup.appendChild(body);

  Object.assign(popup.style, {
    position: "fixed",
    top: "20px",
    right: "20px",
    maxWidth: "340px",
    padding: "12px 16px",
    background: "#FFFFFF",
    border: "1px solid #DDDDDD",
    color: "#222222",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    borderRadius: "14px",
    boxShadow: "0 1px 2px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.08), 0 12px 24px rgba(0,0,0,0.06)",
    zIndex: "2147483647",
    opacity: "0",
    transform: "translateY(-8px)",
    transition: "opacity 0.2s ease, transform 0.2s ease"
  });

  document.body.appendChild(popup);

  requestAnimationFrame(() => {
    popup.style.opacity = "1";
    popup.style.transform = "translateY(0)";
  });

  const duration = isMultiline ? 7000 : 3500;
  setTimeout(() => {
    if (!popup.isConnected) return;
    popup.style.opacity = "0";
    popup.style.transform = "translateY(-8px)";
    setTimeout(() => popup.remove(), 220);
  }, duration);
}
