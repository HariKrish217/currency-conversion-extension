# Smart Currency OCR Converter  
A Chrome extension that converts prices detected from **text selection** or **OCR on images** into your preferred currency — instantly, accurately, and beautifully.

Powered by **Tesseract.js OCR**, smart regex cleaning, and live exchange rates.  
Perfect for travelers, shoppers, students, and anyone browsing global prices.

---

### Features

#### *OCR (Optical Character Recognition)*
Right-click on any image → **Extract prices automatically**  
Works on:
- Product photos  
- Posters  
- Menu screenshots  
- Ads  
- Pricing banners  

#### *Text Selection Conversion*
Select any text like:
$20
€15.99
₹2,099
£49
(currently works for dollars,euros,britsh pound and ruppees)

The extension instantly converts it to your selected currency.

#### *Live Exchange Rates*
Uses real-time conversion via exchangerate-api.
Your Choice of Output Currency
Choose from:
- INR  
- USD  
- EUR  
- GBP  
- JPY
- you can add currency of your own choice 

Stored using Chrome Sync — your preference is always remembered.

#### *Smart OCR Cleaning*
Fixes common OCR issues:
- Broken spacing (`2 95` → `2.95`)
- OCR noise removal  
- Symbol extraction (`$`, `₹`, `€`, `£`)  
- Misread characters (`g g`, `O`, etc.)

---
### Popup ui
<img src="images/Screenshot 2025-12-06 122550.png" width="300"> 
---
###Screenshots
<img src="images/Screenshot 2026-11-19 180650.png" width="300"> 
<img src="images/Screenshot 2026-11-19 180615.png" width="300"> 
---
### OCR Processing Workflow

1. Right-click an image and select the OCR extraction option.
2. Tesseract.js processes the image and extracts its text.
3. The extracted text goes through cleaning and currency-value detection.
4. The extension currently identifies the first detected currency value and converts it using the selected target currency.

**Current limitation:** When an image contains multiple currency values, only the first detected value is converted. Supporting selection from multiple detected values would be a potential future enhancement.
---
### Architecture

- **Chrome Extension**
  - **Content Script**
    - Text selection and webpage interaction
  - **Background Script**
    - Exchange-rate API communication
  - **Popup**
    - Currency preferences and settings
  - **OCR Integration**
    - Tesseract.js text recognition

---
### *Folder structure*
smart-currency-ocr-extension/ 
│   
├── manifest.json    
├── background.js    
├── content.js    
├── popup.html    
├── popup.js    
├── styles.css    
│    
├── icons/    
│   ├── icon16.png    
│   ├── icon32.png    
│   ├── icon48.png    
│   └── icon128.png    
  
---

### *Support the Project*

If you find this extension useful:
Star the GitHub repo
Share it with friends
Contribute ideas or improvements

# *Author*
Built by *Arch*



    
