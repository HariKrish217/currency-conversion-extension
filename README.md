# Smart Currency OCR Converter

A Chrome extension that converts currency values detected through text selection or image-based OCR into your preferred currency.

Powered by **Tesseract.js OCR**, regular-expression-based text processing, and ExchangeRate-API integration.

## Features

### 1. Image-Based OCR

Right-click an image and select **Extract Text (Tesseract OCR)** to identify currency values using Optical Character Recognition (OCR).

Supports images such as:

- Product photos
- Posters
- Menu screenshots
- Advertisements
- Pricing banners

The extracted text is processed to identify currency values and convert them into your preferred target currency.

### 2. Text Selection Conversion

Select currency values directly from webpages to convert them.

Examples:

`$20` · `€15.99` · `₹2,099` · `£49`

Currently supported source currencies:

- US Dollar (USD)
- Euro (EUR)
- Indian Rupee (INR)
- British Pound (GBP)

The extension identifies the selected currency value and converts it into your preferred target currency.

### 3. Exchange Rates and Currency Preferences

Uses ExchangeRate-API to retrieve exchange rates for currency conversion.

Available target currency options include:

- INR
- USD
- EUR
- GBP
- JPY

Users can also select other currency codes supported by the exchange-rate API.

Your preferred target currency is stored using Chrome Sync, allowing the preference to persist across supported Chrome sessions.

### 4. Smart OCR Cleaning

OCR output can contain incorrectly recognised characters and formatting. The extension applies text-cleaning and number-repair rules to address common recognition issues.

These include:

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
3. Tesseract.js extracts the text from the selected image.
4. The extracted text is sent to the background service worker.
5. The background script cleans the extracted text and identifies currency values using regular expressions.
6. The OCR handler selects the **first detected currency value** for conversion.
7. The selected value is converted using the retrieved exchange rate.
8. The converted result is displayed through the extension's popup overlay.

**Current limitation:** When an image contains multiple currency values, the extension currently selects the first detected value rather than allowing the user to choose which value to convert. Selecting from multiple detected values is a potential future enhancement.

## Architecture

The extension uses separate components to handle webpage interaction, background processing, user preferences, and OCR.

- **Chrome Extension**
  - **Content Script**
    - Detects selected text on webpages.
    - Handles webpage interaction.
    - Initiates OCR processing.
    - Displays conversion results.
    - Communicates with the background service worker.
  - **Background Service Worker**
    - Handles messages between extension components.
    - Parses currency values.
    - Processes OCR-extracted text.
    - Communicates with the exchange-rate API.
    - Manages exchange-rate caching.
    - Registers the image context menu.
  - **Popup**
    - Provides currency preferences and settings.
  - **OCR Integration**
    - Uses Tesseract.js for image-based text recognition.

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

**Note:** After modifying the extension's source code, reload it from the Chrome Extensions page to apply the changes. You may also need to refresh webpages where the content script is running.

## API Integration and Error Handling

The extension uses ExchangeRate-API to retrieve exchange rates and perform currency conversions.

### Conversion Workflow

1. The background service worker receives a currency conversion request.
2. The source currency is identified from its currency symbol.
3. The extension checks its local exchange-rate cache.
4. If a valid cached rate is unavailable, it sends a request to ExchangeRate-API.
5. The retrieved exchange rates are used to calculate the converted amount.
6. The converted result is sent to the content script for display.

### Exchange-Rate Caching

To reduce repeated API requests, the extension implements local caching using Chrome Storage.

- Exchange rates are stored using `chrome.storage.local`.
- Each cached entry includes a timestamp and the corresponding exchange rates.
- Cached rates remain valid for 30 minutes.
- Once the cache expires, the extension fetches updated rates from the API.

### Validation and Failure Handling

The current implementation includes the following checks:

- **HTTP response validation:** Checks the API response status using `response.ok`.
- **API response validation:** Verifies that the exchange-rate data is present and has the expected structure.
- **Target currency validation:** Checks whether the requested target currency exists in the retrieved exchange-rate data.
- **Conversion validation:** Checks that the calculated conversion result is a valid number.
- **OCR validation:** Displays a message when no valid currency values are detected in an image.
- **Conversion failure handling:** Catches conversion errors and displays a generic error message to the user.
- **Display failure handling:** Logs errors if the conversion result cannot be delivered to the content script.

**Current limitation:** Although conversion failures are caught and a user-friendly fallback message is displayed, more specific error messages and retry mechanisms could improve the experience.

## Known Limitations

- Image-based OCR currently converts only the first detected currency value.
- Users cannot manually select a particular price when an image contains multiple currency values.
- OCR accuracy depends on image quality, text clarity, and character recognition.
- Currency identification currently relies on the supported currency symbols.
- API and network failures are handled with a generic error message rather than detailed recovery guidance.

## Folder Structure

```text
currency-conversion-extension/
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
- Improve OCR accuracy when processing images containing multiple prices.
- Provide more specific API and network error messages.
- Implement retry mechanisms for failed API requests.
- Improve the overall user experience and conversion feedback.

## Support the Project

If you find this extension useful:

- Star the GitHub repository.
- Share it with others.
- Contribute ideas or improvements.

## Author

Built by **Arch**.
