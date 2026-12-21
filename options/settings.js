const statusBadge = document.getElementById("status-badge");
const statusDetail = document.getElementById("status-detail");
const textModelEl = document.getElementById("text-model-status");
const visionModelEl = document.getElementById("vision-model-status");
const checkBtn = document.getElementById("check-btn");
const saveBtn = document.getElementById("save-btn");
const saveMsg = document.getElementById("save-msg");
const ollamaUrlInput = document.getElementById("ollama-url");
const targetCurrencySelect = document.getElementById("target-currency");

function renderStatus(status) {
  statusBadge.className = "status-badge";

  if (!status?.online) {
    statusBadge.classList.add("err");
    statusBadge.textContent = "Offline";
    statusDetail.textContent = status?.error || "Could not connect to Ollama.";
    textModelEl.textContent = "Unavailable";
    visionModelEl.textContent = "Unavailable";
    return;
  }

  if (status.corsError) {
    statusBadge.classList.add("err");
    statusBadge.textContent = "CORS blocked (403)";
    statusDetail.textContent = status.error;
    textModelEl.textContent = "Blocked";
    visionModelEl.textContent = "Blocked";
    return;
  }

  if (status.mode === "dual") {
    statusBadge.classList.add("ok");
    statusBadge.textContent = "Dual-model ready";
    statusDetail.textContent = `Connected to ${status.baseUrl} (${status.installedModels.length} model(s) installed).`;
  } else if (status.mode === "text-only") {
    statusBadge.classList.add("warn");
    statusBadge.textContent = "Text-only fallback";
    statusDetail.textContent = `Vision model missing — bills will fall back to Tesseract + ${status.textModel.matchedTag}.`;
  } else {
    statusBadge.classList.add("warn");
    statusBadge.textContent = "Connected (models missing)";
    statusDetail.textContent = `Ollama is online at ${status.baseUrl}, but required models were not found.`;
  }

  textModelEl.textContent = status.textModel.available
    ? `${status.textModel.matchedTag} (ready)`
    : `${status.textModel.name} (missing)`;
  visionModelEl.textContent = status.visionModel.available
    ? `${status.visionModel.matchedTag} (ready)`
    : `${status.visionModel.name} (missing)`;
}

function checkStatus() {
  statusBadge.className = "status-badge";
  statusBadge.textContent = "Checking…";
  statusDetail.textContent = "";

  chrome.runtime.sendMessage({ type: "GET_AI_STATUS" }, (response) => {
    if (chrome.runtime.lastError || !response?.ok) {
      renderStatus({
        online: false,
        error: chrome.runtime.lastError?.message || response?.error || "Status check failed."
      });
      return;
    }
    renderStatus(response.status);
  });
}

function loadSettings() {
  chrome.storage.sync.get(["ollamaUrl", "targetCurrency"], (data) => {
    ollamaUrlInput.value = data.ollamaUrl || "http://localhost:11434";
    targetCurrencySelect.value = data.targetCurrency || "USD";
  });
}

saveBtn.addEventListener("click", () => {
  const ollamaUrl = ollamaUrlInput.value.trim().replace(/\/+$/, "") || "http://localhost:11434";
  const targetCurrency = targetCurrencySelect.value;

  chrome.storage.sync.set({ ollamaUrl, targetCurrency }, () => {
    saveMsg.textContent = "Saved.";
    setTimeout(() => { saveMsg.textContent = ""; }, 2000);
    checkStatus();
  });
});

checkBtn.addEventListener("click", checkStatus);

loadSettings();
checkStatus();
