/**
 * ExchangeRate-API service with 30-minute caching and stale-cache fallback.
 * Supports dependency injection for unit testing outside Chrome.
 */

export const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const CACHE_KEY_PREFIX = "fx_rates_";
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

function getDefaultStorage() {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    return chrome.storage.local;
  }
  return null;
}

async function fetchWithTimeout(fetchFn, url, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retrieves exchange rates for a base currency.
 * 1. Returns fresh cache if within TTL.
 * 2. Otherwise fetches from ExchangeRate-API and caches.
 * 3. If fetch fails and a stale cache entry exists, returns stale rates with `stale: true`.
 *
 * @param {string} baseCurrency
 * @param {{
 *   storage?: { get: Function, set: Function } | null,
 *   fetchFn?: typeof fetch,
 *   nowFn?: () => number,
 *   ttlMs?: number,
 *   forceRefresh?: boolean
 * }} [options]
 * @returns {Promise<{ rates: Record<string, number>, stale: boolean, updatedAt: number, source: "cache" | "network" | "stale-cache", warning?: string }>}
 */
export async function getRates(baseCurrency, options = {}) {
  const from = String(baseCurrency || "USD").toUpperCase();
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const fetchFn = options.fetchFn || globalThis.fetch;
  const nowFn = options.nowFn || Date.now;
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const cacheKey = `${CACHE_KEY_PREFIX}${from}`;

  let cachedEntry = null;
  if (storage) {
    const stored = await storage.get(cacheKey);
    cachedEntry = stored?.[cacheKey] || null;

    // Also support legacy cache key written by v1.0 background.js
    if (!cachedEntry) {
      const legacy = await storage.get(from);
      if (legacy?.[from]?.rates && legacy?.[from]?.timestamp) {
        cachedEntry = legacy[from];
      }
    }
  }

  if (
    !options.forceRefresh &&
    cachedEntry &&
    cachedEntry.rates &&
    nowFn() - cachedEntry.timestamp < ttlMs
  ) {
    return {
      rates: cachedEntry.rates,
      stale: false,
      updatedAt: cachedEntry.timestamp,
      source: "cache"
    };
  }

  try {
    const response = await fetchWithTimeout(
      fetchFn,
      `https://api.exchangerate-api.com/v4/latest/${encodeURIComponent(from)}`
    );

    if (!response.ok) {
      throw new Error(`Exchange rate API request failed (${response.status})`);
    }

    const data = await response.json();
    if (!data || !data.rates || typeof data.rates !== "object") {
      throw new Error("Invalid exchange rate data received.");
    }

    const updatedAt = nowFn();
    if (storage) {
      await storage.set({
        [cacheKey]: {
          timestamp: updatedAt,
          rates: data.rates
        }
      });
    }

    return {
      rates: data.rates,
      stale: false,
      updatedAt,
      source: "network"
    };
  } catch (err) {
    if (cachedEntry && cachedEntry.rates && typeof cachedEntry.rates === "object") {
      return {
        rates: cachedEntry.rates,
        stale: true,
        updatedAt: cachedEntry.timestamp,
        source: "stale-cache",
        warning: `Using cached rates from ${new Date(cachedEntry.timestamp).toLocaleString()} (${err.message}).`
      };
    }
    throw err;
  }
}
