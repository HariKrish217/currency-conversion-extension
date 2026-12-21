/**
 * Local Ollama AI Service.
 * Strictly local-only (http://localhost:11434) — no cloud LLM APIs.
 *
 * Optimized for NVIDIA GTX 1650 (4GB VRAM) + 16GB RAM:
 * - Sequential request queue so only one model loads in VRAM at a time
 * - Compact JSON prompts & bounded num_predict
 * - Request timeouts via AbortController
 * - Short keep_alive to free VRAM cleanly between text & vision models
 * - In-memory response caching (TTL + bounded size)
 * - Automatic dual-model availability detection with text-only fallback
 */

import { extractJSON, validateOllamaChatResponse } from "../utils/ai-response-validator.js";

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";
export const DEFAULT_TEXT_MODEL = "qwen2.5:3b";
export const DEFAULT_VISION_MODEL = "qwen2.5vl:3b";

const DEFAULT_TEXT_TIMEOUT_MS = 25_000;
const DEFAULT_VISION_TIMEOUT_MS = 60_000;
const DEFAULT_STATUS_TIMEOUT_MS = 4_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;

// In-memory sequential queue to prevent simultaneous model loads in 4GB VRAM
let requestChain = Promise.resolve();

// In-memory response cache
const responseCache = new Map();

function enqueue(taskFn) {
  const run = requestChain.then(taskFn, taskFn);
  requestChain = run.catch(() => {});
  return run;
}

function getCacheKey(model, systemPrompt, userPrompt, hasImages) {
  if (hasImages) return null; // Avoid caching large base64 payloads in memory
  return `${model}::${systemPrompt || ""}::${userPrompt}`;
}

function getCachedResponse(key) {
  if (!key) return null;
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > DEFAULT_CACHE_TTL_MS) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedResponse(key, value) {
  if (!key) return;
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    responseCache.delete(oldestKey);
  }
  responseCache.set(key, { timestamp: Date.now(), value });
}

export function clearAICache() {
  responseCache.clear();
}

/**
 * Reads user Ollama configuration from chrome.storage.sync (or defaults).
 */
export async function getOllamaConfig() {
  const defaults = {
    ollamaUrl: DEFAULT_OLLAMA_BASE_URL,
    textModel: DEFAULT_TEXT_MODEL,
    visionModel: DEFAULT_VISION_MODEL,
    keepAlive: "2m"
  };

  if (typeof chrome !== "undefined" && chrome.storage?.sync) {
    const stored = await chrome.storage.sync.get([
      "ollamaUrl",
      "textModel",
      "visionModel",
      "keepAlive"
    ]);
    return {
      ollamaUrl: (stored.ollamaUrl || defaults.ollamaUrl).replace(/\/+$/, ""),
      textModel: stored.textModel || defaults.textModel,
      visionModel: stored.visionModel || defaults.visionModel,
      keepAlive: stored.keepAlive || defaults.keepAlive
    };
  }

  return defaults;
}

/**
 * Matches a requested model name against installed Ollama model tags.
 * Allows exact match (e.g. "qwen2.5:3b") or prefix tag match (e.g. "qwen2.5:3b-instruct").
 *
 * @param {string} requested
 * @param {string[]} installedTags
 * @returns {string | null}
 */
export function matchInstalledModel(requested, installedTags) {
  if (!requested || !Array.isArray(installedTags)) return null;
  const reqLower = requested.toLowerCase();

  const exact = installedTags.find((tag) => tag.toLowerCase() === reqLower);
  if (exact) return exact;

  const baseName = reqLower.split(":")[0];
  const withLatest = installedTags.find((tag) => tag.toLowerCase() === `${baseName}:latest`);
  if (withLatest) return withLatest;

  // Fallback: match same model family/size prefix (e.g., qwen2.5:3b -> qwen2.5:3b-instruct)
  const prefix = installedTags.find((tag) => tag.toLowerCase().startsWith(reqLower));
  return prefix || null;
}

async function fetchWithTimeout(fetchFn, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks Ollama server connectivity and dual-model availability.
 *
 * @param {{
 *   baseUrl?: string,
 *   textModel?: string,
 *   visionModel?: string,
 *   fetchFn?: typeof fetch,
 *   timeoutMs?: number
 * }} [options]
 */
export async function checkAvailability(options = {}) {
  const config = await getOllamaConfig();
  const baseUrl = (options.baseUrl || config.ollamaUrl).replace(/\/+$/, "");
  const textModelReq = options.textModel || config.textModel;
  const visionModelReq = options.visionModel || config.visionModel;
  const fetchFn = options.fetchFn || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;

  try {
    const response = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/tags`,
      { method: "GET" },
      timeoutMs
    );

    if (response.status === 403) {
      return {
        online: true,
        corsError: true,
        baseUrl,
        mode: "offline",
        installedModels: [],
        textModel: { name: textModelReq, available: false, matchedTag: null },
        visionModel: { name: visionModelReq, available: false, matchedTag: null },
        error: 'Ollama rejected the request (403). Set OLLAMA_ORIGINS="chrome-extension://*" and restart Ollama.'
      };
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    const installedModels = Array.isArray(data?.models)
      ? data.models.map((m) => m.name).filter(Boolean)
      : [];

    const textTag = matchInstalledModel(textModelReq, installedModels);
    const visionTag = matchInstalledModel(visionModelReq, installedModels);

    let mode = "offline";
    if (textTag && visionTag) {
      mode = "dual";
    } else if (textTag) {
      mode = "text-only";
    } else if (visionTag) {
      mode = "vision-only";
    }

    return {
      online: true,
      corsError: false,
      baseUrl,
      mode,
      installedModels,
      textModel: { name: textModelReq, available: Boolean(textTag), matchedTag: textTag },
      visionModel: { name: visionModelReq, available: Boolean(visionTag), matchedTag: visionTag },
      error: null
    };
  } catch (err) {
    const isAbort = err.name === "AbortError";
    return {
      online: false,
      corsError: false,
      baseUrl,
      mode: "offline",
      installedModels: [],
      textModel: { name: textModelReq, available: false, matchedTag: null },
      visionModel: { name: visionModelReq, available: false, matchedTag: null },
      error: isAbort
        ? `Ollama timed out at ${baseUrl}.`
        : `Could not reach Ollama at ${baseUrl} (${err.message}).`
    };
  }
}

/**
 * Calls local Ollama /api/chat sequentially with timeout, caching, and JSON parsing.
 *
 * @param {{
 *   model?: string,
 *   system?: string,
 *   prompt: string,
 *   images?: string[],
 *   json?: boolean,
 *   temperature?: number,
 *   numPredict?: number,
 *   timeoutMs?: number,
 *   useCache?: boolean,
 *   baseUrl?: string,
 *   keepAlive?: string,
 *   fetchFn?: typeof fetch
 * }} params
 */
export async function chat(params) {
  const {
    system = "",
    prompt,
    images = [],
    json = true,
    temperature = 0,
    numPredict = 512,
    useCache = true,
    fetchFn = globalThis.fetch
  } = params;

  const config = await getOllamaConfig();
  const baseUrl = (params.baseUrl || config.ollamaUrl).replace(/\/+$/, "");
  const model = params.model || (images.length > 0 ? config.visionModel : config.textModel);
  const keepAlive = params.keepAlive || config.keepAlive;
  const timeoutMs =
    params.timeoutMs ?? (images.length > 0 ? DEFAULT_VISION_TIMEOUT_MS : DEFAULT_TEXT_TIMEOUT_MS);

  const cacheKey = useCache ? getCacheKey(model, system, prompt, images.length > 0) : null;
  if (cacheKey) {
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }
  }

  return enqueue(async () => {
    const messages = [];
    if (system) {
      messages.push({ role: "system", content: system });
    }

    const userMessage = { role: "user", content: prompt };
    if (images.length > 0) {
      userMessage.images = images.map((img) =>
        img.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "")
      );
    }
    messages.push(userMessage);

    const body = {
      model,
      messages,
      stream: false,
      keep_alive: keepAlive,
      options: {
        temperature,
        num_predict: numPredict
      }
    };

    if (json) {
      body.format = "json";
    }

    const response = await fetchWithTimeout(
      fetchFn,
      `${baseUrl}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      },
      timeoutMs
    );

    if (response.status === 403) {
      throw new Error(
        'Ollama rejected the request (403). Set OLLAMA_ORIGINS="chrome-extension://*" and restart Ollama.'
      );
    }

    if (!response.ok) {
      throw new Error(`Ollama /api/chat failed (${response.status}).`);
    }

    const payload = await response.json();
    const extracted = validateOllamaChatResponse(payload);
    if (!extracted.ok) {
      throw new Error(extracted.error);
    }

    let result;
    if (json) {
      const parsed = extractJSON(extracted.content);
      if (!parsed.ok) {
        throw new Error(`AI returned invalid JSON: ${parsed.error}`);
      }
      result = {
        ok: true,
        model,
        raw: extracted.content,
        data: parsed.value,
        cached: false
      };
    } else {
      result = {
        ok: true,
        model,
        raw: extracted.content,
        data: null,
        cached: false
      };
    }

    if (cacheKey) {
      setCachedResponse(cacheKey, result);
    }

    return result;
  });
}

/**
 * Downscales an image Data URL before sending it to the vision model
 * to keep VRAM usage and latency low on 4GB GPUs.
 *
 * @param {string} dataUrl
 * @param {number} [maxDim=1024]
 * @param {number} [quality=0.82]
 * @returns {Promise<string>}
 */
export async function downscaleImageDataUrl(dataUrl, maxDim = 1024, quality = 0.82) {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    return dataUrl;
  }

  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);

    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    const arrayBuffer = await outBlob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return dataUrl;
  }
}
