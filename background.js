
// ===================================================
// EXTENSION INSTALLATION
// ===================================================

chrome.runtime.onInstalled.addListener(() => {
  console.log("Service worker installed/updated");

  // Register context menu
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tesseract-ocr",
      title: "Extract Text (Tesseract OCR)",
      contexts: ["image"]
    });
  });
});


// ===================================================
// OCR TEXT CLEANING
// ===================================================

function cleanOCRText(text) {
  return text
    .replace(/[^\w\s$.€£₹]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}


// ===================================================
// REPAIR BROKEN OCR NUMBERS
// ===================================================

function repairBrokenNumbers(text) {
  return text
    .replace(/(\d)\s?g\s?g\s?(\d)/gi, "$1.$2")
    .replace(/(\d)\s?O\s?(\d)/gi, "$1.$2")
    .replace(/(\d)\s+(\d{2})\b/g, "$1.$2")
    .replace(/\s+/g, " ");
}


// ===================================================
// SMART PRICE EXTRACTION
// ===================================================

function extractSmartPrices(text) {
  let cleaned = cleanOCRText(text);
  cleaned = repairBrokenNumbers(cleaned);

  const regex = /([₹$€£])\s*\d[\d,]*(?:\.\d+)?/g;

  const matches = cleaned.match(regex);

  if (!matches) return [];

  return matches.map(match => match.replace(/\s+/g, ""));
}


// ===================================================
// CURRENCY PARSING
// ===================================================

function parseCurrency(text) {
  const match = text.match(/([₹$€£])\s?(\d[\d,]*(?:\.\d+)?)/);

  if (!match) return null;

  const symbol = match[1];
  const amount = parseFloat(match[2].replace(/,/g, ""));

  const currencyMap = {
    "$": "USD",
    "₹": "INR",
    "€": "EUR",
    "£": "GBP"
  };

  return {
    from: currencyMap[symbol],
    amount
  };
}


// ===================================================
// EXCHANGE RATE CACHING
// ===================================================

const CACHE_TTL = 30 * 60 * 1000; // 30 minutes

async function getRates(from) {
  // Check local cache
  const cached = await chrome.storage.local.get(from);

  const entry = cached[from];

  if (entry && Date.now() - entry.timestamp < CACHE_TTL) {
    console.log(`Using cached exchange rates for ${from}`);
    return entry.rates;
  }

  // Fetch fresh exchange rates
  console.log(`Fetching exchange rates for ${from}`);

  const response = await fetch(
    `https://api.exchangerate-api.com/v4/latest/${from}`
  );

  if (!response.ok) {
    throw new Error(
      `Exchange rate API request failed (${response.status})`
    );
  }

  const data = await response.json();

  // Validate API response
  if (!data || !data.rates || typeof data.rates !== "object") {
    throw new Error("Invalid exchange rate data received.");
  }

  // Store rates in local cache
  await chrome.storage.local.set({
    [from]: {
      timestamp: Date.now(),
      rates: data.rates
    }
  });

  return data.rates;
}


// ===================================================
// CURRENCY CONVERSION
// ===================================================

async function getConvertedValue(amount, from, to) {
  const rates = await getRates(from);

  if (!rates[to] || !Number.isFinite(rates[to])) {
    throw new Error(`Exchange rate unavailable for ${to}`);
  }

  const converted = amount * rates[to];

  if (!Number.isFinite(converted)) {
    throw new Error("Currency conversion produced an invalid result.");
  }

  return converted;
}


// ===================================================
// GET USER'S PREFERRED CURRENCY
// ===================================================

async function getTargetCurrency() {
  const data = await chrome.storage.sync.get("targetCurrency");

  return data.targetCurrency || "USD";
}


// ===================================================
// DISPLAY RESULT IN CONTENT SCRIPT
// ===================================================

async function showResult(tabId, value) {
  if (!tabId) return;

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "SHOW_POPUP",
      value
    });
  } catch (error) {
    console.error("Unable to display conversion result:", error);
  }
}


// ===================================================
// HANDLE CURRENCY CONVERSION
// ===================================================

async function handleConversion(text, tabId) {
  try {
    const parsed = parseCurrency(text);

    if (!parsed) {
      await showResult(tabId, "No valid currency value found.");
      return;
    }

    const { from, amount } = parsed;

    const toCurrency = await getTargetCurrency();

    const converted = await getConvertedValue(
      amount,
      from,
      toCurrency
    );

    await showResult(
      tabId,
      `${text} = ${toCurrency} ${converted.toFixed(2)}`
    );

  } catch (error) {
    console.error("Currency conversion failed:", error);

    await showResult(
      tabId,
      "Unable to convert currency. Please check your internet connection and try again."
    );
  }
}


// ===================================================
// MESSAGE HANDLING
// ===================================================

chrome.runtime.onMessage.addListener((msg, sender) => {

  const tabId = sender.tab?.id;

  // TEXT SELECTION CONVERSION
  if (msg.type === "TEXT_SELECTED") {
    void handleConversion(msg.text, tabId);
  }


  // OCR IMAGE CONVERSION
  else if (msg.type === "OCR_TEXT") {

    const prices = extractSmartPrices(msg.text);

    if (prices.length === 0) {
      void showResult(tabId, "No valid price found in image.");
      return;
    }

    // Convert the FIRST detected currency value
    const selectedPrice = prices[0];

    console.log("Detected OCR prices:", prices);
    console.log("Selected price for conversion:", selectedPrice);

    void handleConversion(selectedPrice, tabId);
  }
});


// ===================================================
// CONTEXT MENU HANDLING
// ===================================================

chrome.contextMenus.onClicked.addListener((info, tab) => {

  if (info.menuItemId === "tesseract-ocr" && tab?.id) {

    chrome.tabs.sendMessage(tab.id, {
      type: "RUN_TESSERACT",
      imageUrl: info.srcUrl
    }).catch(error => {
      console.error("Unable to initiate OCR:", error);
    });

  }

});
