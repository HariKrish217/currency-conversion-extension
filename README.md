# Smart Currency AI

A privacy-first Chrome Extension (Manifest V3) that converts currencies from webpage selections, images, natural-language queries, and bills/receipts — powered by **local Ollama** (`qwen2.5:3b` + `qwen2.5vl:3b`), **Tesseract.js OCR**, and **ExchangeRate-API**. No cloud LLM APIs are used.

## Features

### 1. Clean Webpage Price Conversion (`mouseup`)
- Highlight any standalone price (e.g., `$49.99`, `₹2,099`, `₹2,099/-`, `US$120`, `€15.99`, `Rs. 1,250.50`, `100 EUR`) to convert it instantly.
- Automatically ignores normal prose and paragraphs so you never get noisy false-positive popups while browsing.
- Direct `sendResponse` return path with auto-retry script injection for already-open tabs and SPAs.

### 2. Opt-In Block Extraction (Context Menu)
- Select any block of text containing multiple prices, right-click, and choose **Smart Currency AI: Extract prices from selection**.
- Disambiguates ambiguous symbols (`$`, `¥`, `Rs`/`Rs.`) using surrounding text context and converts every price found.

### 3. Intelligent OCR Correction (Accept / Reject per Change)
- Right-click any image → **Extract & Convert Price (Tesseract OCR)**, or paste raw OCR text into the popup's **OCR** tab.
- Uses **local Ollama (`qwen2.5:3b`)** to suggest spelling/formatting fixes with a deterministic fallback if Ollama is offline.
- Every suggested change can be **accepted or rejected individually**, and **numeric guardrails** flag any edit that changes a number (defaulting numeric edits to rejected for safety).
- Converts **all** detected OCR prices (not just the first).

### 4. Context-Aware Currency Detection
- Resolves ambiguous symbols:
  - `$` → `USD`, `CAD`, `AUD`, `SGD`, `NZD`, `HKD`, `MXN`
  - `¥` → `JPY`, `CNY`
  - `Rs` / `Rs.` → `INR`, `PKR`, `LKR`, `NPR`
- Uses fast deterministic heuristics first, then local Ollama (`qwen2.5:3b`, strictly validated against allowed codes), returning `confidence`, `reason`, and `source` with manual override support.

### 5. Natural-Language Currency Assistant
- Ask questions in plain English in the **Assistant** tab (e.g., `convert $50 to INR`, `$20 + €10 in INR`, `compare $100 vs €85 in INR`, `EUR to JPY rate`).
- **Ollama extracts intent & entities only** — JavaScript fetches exchange rates and performs **all arithmetic deterministically**.
- Includes a fast deterministic parser fallback when Ollama is offline.

### 6. Bill / Invoice / Receipt Dual-Source Verification
- Upload a receipt image (optional) and/or paste Tesseract OCR text in the **Bill** tab.
- **Sequential dual-source extraction** (optimized for 4GB VRAM GPUs like GTX 1650):
  1. Tesseract OCR text → `qwen2.5:3b` JSON extraction
  2. Downscaled image (max `1024px`) → `qwen2.5vl:3b` vision cross-check
  3. Automatic fallback to Tesseract + `qwen2.5:3b` if the vision model is unavailable
- **Deterministic JS reconciliation** (`qty × unit_price = line_total`, `subtotal + tax - discount = total`).
- Separately flags **conflicts**, **missing (`null`)**, and **unreadable** fields.
- Manual editing with instant re-reconciliation, full-bill conversion (original + converted values), and **CSV / JSON export**.

### 7. Exchange-Rate Caching & Stale-Cache Fallback
- Caches ExchangeRate-API responses in `chrome.storage.local` for **30 minutes**.
- If a refresh fails (offline / API error), automatically falls back to the stale cache and labels the result `(cached)`.

## Screenshots

### Extension Popup (v2.0 — Dual AI)
![Extension Popup](images/Screenshot%202026-12-22%20121857.png)

### Text Selection Currency Conversion
![Text Selection Conversion](images/Screenshot%202026-12-22%20121839.png)

### Image-Based OCR Conversion
![OCR Conversion](images/Screenshot%202026-11-19%20180615.png)

## Local Ollama Setup

1. Install [Ollama](https://ollama.com/) and pull the required local models:
   ```powershell
   ollama pull qwen2.5:3b
   ollama pull qwen2.5vl:3b
   ```
   *(If `qwen2.5vl:3b` is skipped, the extension automatically runs in text-only fallback mode.)*

2. Allow your Chrome extension to call local Ollama (CORS). After loading the extension in Chrome, copy its ID from `chrome://extensions/` and set `OLLAMA_ORIGINS`:
   ```powershell
   [Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "chrome-extension://<your-extension-id>", "User")
   ```
   *(Or use `chrome-extension://*` during development.)*

3. **Restart Ollama** (from the Start Menu / system tray) so it picks up `OLLAMA_ORIGINS`.

4. Verify your setup:
   ```powershell
   ollama list
   ```

## Extension Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/HariKrish217/currency-conversion-extension.git
   cd currency-conversion-extension
   ```
2. Open Chrome and go to `chrome://extensions/`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the repository root containing `manifest.json`.
5. Open the popup and check the header status pill (**Dual AI** = both models ready, **Text AI** = fallback mode, **Offline** / **CORS** = check settings).

Click the status pill at any time to open the **Settings & Status** page (`options/settings.html`).

## Architecture & Folder Structure

```text
currency-conversion-extension/
├── manifest.json                 # MV3 config (module service worker, localhost host permissions)
├── background.js                 # ES module service worker routing all features
├── content.js                    # Clean-price mouseup, OCR runner, CORS fallback, toast UI
├── popup.html / popup.js / styles.css   # Airbnb-inspired 4-tab popup UI
├── tesseract.min.js              # Tesseract.js v4.x OCR engine
│
├── services/
│   ├── ai-service.js             # Local Ollama client, sequential 4GB VRAM queue, timeouts, caching
│   ├── assistant-service.js      # NL intent/entity extraction + deterministic math & fallback parser
│   ├── currency-service.js       # Conversion, multi-price conversion, context-aware detection
│   ├── document-service.js       # Dual-source bill verification, edits, conversion, CSV/JSON export
│   ├── exchange-rate-service.js  # ExchangeRate-API with 30-min cache + stale-cache fallback
│   └── ocr-service.js            # Comma-safe OCR cleanup, AI repair, per-change diffs
│
├── utils/
│   ├── ai-response-validator.js  # Safe JSON extraction & schema validation for LLM output
│   ├── bill-validator.js         # Deterministic bill reconciliation math
│   ├── currency-parser.js        # Multi-price regex parser & ambiguous symbol detection
│   └── text-validator.js         # Numeric guardrails, cleanOCRText, repairBrokenNumbers
│
├── options/
│   ├── settings.html / settings.js / settings.css
│
├── tests/
│   ├── phase2.test.js
│   ├── phase3.test.js
│   ├── phase4.test.js
│   └── phase5.test.js
│
├── icons/
└── images/
```

## Hardware Optimization Notes
Built and tested on **Windows / NVIDIA GTX 1650 (4GB VRAM) / 16GB RAM**:
- Requests are serialized through an in-memory queue so `qwen2.5:3b` and `qwen2.5vl:3b` never load simultaneously into VRAM.
- Uses compact JSON prompts (`temperature: 0`, bounded `num_predict`), `keep_alive: "2m"`, timeouts via `AbortController`, and in-memory TTL response caching.
- Downscales receipt images to max `1024px` JPEG before calling the vision model.

## Running Tests

Requires Node.js 20+ (uses the built-in `node:test` runner — zero external packages):

```bash
node --test tests/phase2.test.js tests/phase3.test.js tests/phase4.test.js tests/phase5.test.js
```

## Fixed v1.0 Issues
- Fixed `cleanOCRText` stripping commas (which broke values like `₹2,099`).
- Fixed `repairBrokenNumbers` turning `1O0` into `1.0` instead of `100`.
- Fixed OCR only converting the first detected price (now converts all prices).
- Added stale-cache fallback for ExchangeRate-API outages.
- Fixed `"Receiving end does not exist"` errors via auto-injection retry in `background.js`.

## Author
Built by **HariKrish217 (Arch)**.
