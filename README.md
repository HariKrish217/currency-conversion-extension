# Smart Currency OCR Converter

A Chrome extension that converts currency values detected through text selection or image-based OCR into your preferred currency.

Powered by **Tesseract.js OCR**, regular-expression-based text cleaning, and ExchangeRate-API integration.

## Features

### 1. Image-Based OCR

Right-click an image and select **Extract Text (Tesseract OCR)** to identify currency values using OCR.

Supports:
- Product photos
- Posters
- Menu screenshots
- Advertisements
- Pricing banners

The extracted text is processed to identify currency values and convert them into your preferred target currency.

### 2. Text Selection Conversion

Select currency values directly from webpages, such as:

`$20` · `€15.99` · `₹2,099` · `£49`

Currently supports the following source currencies:

- US Dollar (USD)
- Euro (EUR)
- Indian Rupee (INR)
- British Pound (GBP)

The extension detects the selected currency value and converts it into your preferred target currency.

### 3. Exchange Rates and Currency Preferences

Uses ExchangeRate-API to retrieve exchange rates for currency conversion.

Available target currencies include:

- INR
- USD
- EUR
- GBP
- JPY

Users can also select other supported currency codes.

Your preferred target currency is stored using Chrome Sync, allowing your preference to persist across supported Chrome sessions.

### 4. Smart OCR Cleaning

Processes extracted OCR text to address common recognition issues:

- Broken spacing (`2 95` → `2.95`)
- OCR noise removal
- Currency symbol extraction (`$`, `₹`, `€`, `£`)
- Common character recognition errors, including misread digits and letters

## Screenshots

### Extension Popup

![Extension Popup](images/Screenshot%202025-12-06%20122550.png)

### Text Selection Currency Conversion

![Text Selection Conversion](images/Screenshot%202026-11-19%20180650.png)

### Image-Based OCR Conversion

![OCR Conversion](images/Screenshot%202026-11-19%20180615.png)

## OCR Processing Workflow

1. Right-click an image and select the OCR extraction option.
2. The content script initiates OCR processing using Tesseract.js.
3. The extracted text is sent to the background service worker.
4. The background script cleans the extracted text and identifies currency values using regular expressions.
5. The currently implemented OCR handler selects the second detected currency value for conversion.
6. The selected value is converted using the retrieved exchange rate.
7. The converted result is displayed through the extension's popup overlay.

**Current limitation:** When an image contains multiple currency values, the extension currently selects a specific detected match rather than allowing the user to choose which value to convert. Supporting selection from multiple detected values would be a potential future enhancement.

## Architecture

- **Chrome Extension**
  - **Content Script**
    - Text selection and webpage interaction
    - Communication with the background service worker
    - Displaying conversion results
  - **Background Service Worker**
    - Message handling
    - Currency parsing and OCR text processing
    - Exchange-rate API communication
    - Exchange-rate caching
    - Context menu registration
  - **Popup**
    - Currency preferences and settings
  - **OCR Integration**
    - Tesseract.js text recognition

## Installation

You can install the extension locally using Chrome Developer Mode.

### Prerequisites

- Google Chrome
- Git (optional, if cloning the repository)

### Steps

1. Clone the repository:

   ```bash
   git clone https://github.com/HariKrish217/currency-conversion-extension.git
   ```

2. Navigate to the cloned project directory:

   ```bash
   cd currency-conversion-extension
   ```

3. Open Google Chrome and navigate to:

   `chrome://extensions/`

4. Enable **Developer mode** using the toggle in the top-right corner.

5. Click **Load unpacked**.

6. Select the project directory containing `manifest.json`.

7. The extension should now appear in your Chrome extensions list.

8. Pin the extension to your browser toolbar for convenient access.

**Note:** After modifying the extension's source code, reload it from the Chrome Extensions page to apply the changes.

## API Integration and Error Handling

The extension uses ExchangeRate-API to retrieve exchange rates and perform currency conversions.

### Conversion Workflow

1. The background service worker receives a currency conversion request.
2. The source currency is identified from the currency symbol.
3. The extension checks its local exchange-rate cache.
4. If a valid cached rate is unavailable, it sends a request to ExchangeRate-API.
5. The retrieved exchange rates are used to calculate the converted amount.
6. The result is sent back to the content script for display.

### Exchange-Rate Caching

To reduce repeated API requests, the extension implements local caching using Chrome Storage.

- Exchange rates are stored using `chrome.storage.local`.
- Each cached entry includes a timestamp and the corresponding exchange rates.
- Cached rates remain valid for 30 minutes.
- Once the cache expires, the extension fetches updated rates from the API.

### Validation and Failure Scenarios

The current implementation includes the following checks:

- **HTTP response validation:** Checks the API response status using `res.ok`.
- **Target currency validation:** Verifies that the requested target currency exists in the returned exchange-rate data.
- **OCR validation:** Displays a message when no valid currency values are detected in an image.
- **API request failures:** Failed requests and network errors are propagated through rejected promises.

**Current limitation:** API and network errors are not yet consistently caught and displayed as user-friendly messages in the extension interface. Improved error handling and retry behaviour are potential future enhancements.

## Folder Structure

```text
smart-currency-ocr-extension/
├── manifest.json
├── background.js
├── content.js
├── popup.html
├── popup.js
├── styles.css
│
└── icons/
    ├── icon16.png
    ├── icon32.png
    ├── icon48.png
    └── icon128.png
```

## Technologies Used

- JavaScript (ES6+)
- Chrome Extension APIs (Manifest V3)
- Tesseract.js
- HTML5
- CSS3
- Chrome Storage API
- Chrome Context Menus API
- ExchangeRate-API
- Regular Expressions (RegEx)

## Future Improvements

- Allow users to select from multiple currency values detected through OCR.
- Improve API error handling and provide user-friendly error messages.
- Implement retry mechanisms for failed API requests.
- Improve OCR accuracy when processing images containing multiple prices.

## Support the Project

If you find this extension useful:

- Star the GitHub repository.
- Share it with others.
- Contribute ideas or improvements.

## Author

Built by **Arch**.
