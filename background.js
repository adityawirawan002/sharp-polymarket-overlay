"use strict";

(function initSharpBackground(globalScope) {
  const API_BASE = "https://sharp.monis.dpdns.org";
  const FREE_SIGNALS_URL = API_BASE + "/api/signals";
  const PRO_SIGNALS_URL = API_BASE + "/api/pro/signals";
  const DISPUTES_URL = API_BASE + "/api/disputes";
  const PERPS_URL = API_BASE + "/api/perps?limit=12&sort=apr";
  const CACHE_TTL_MS = 30000;
  const DISPUTES_CACHE_TTL_MS = 60000;
  const PERPS_CACHE_TTL_MS = 60000;
  const STORAGE_KEY = "sharpProKey";

  const ext = globalScope.browser || globalScope.chrome || null;

  let memoryCache = {
    keyMarker: "",
    expiresAt: 0,
    payload: null
  };

  let disputesCache = {
    keyMarker: "",
    expiresAt: 0,
    payload: null
  };

  let perpsCache = {
    expiresAt: 0,
    payload: null
  };

  function storageGet(key) {
    if (!ext || !ext.storage || !ext.storage.local) {
      return Promise.resolve({});
    }
    try {
      const maybePromise = ext.storage.local.get(key);
      if (maybePromise && typeof maybePromise.then === "function") {
        return maybePromise;
      }
      return new Promise((resolve) => {
        ext.storage.local.get(key, (res) => resolve(res || {}));
      });
    } catch {
      return Promise.resolve({});
    }
  }

  function storageSet(obj) {
    if (!ext || !ext.storage || !ext.storage.local) {
      return Promise.resolve();
    }
    try {
      const maybePromise = ext.storage.local.set(obj);
      if (maybePromise && typeof maybePromise.then === "function") {
        return maybePromise;
      }
      return new Promise((resolve) => {
        ext.storage.local.set(obj, () => resolve());
      });
    } catch {
      return Promise.resolve();
    }
  }

  function storageRemove(key) {
    if (!ext || !ext.storage || !ext.storage.local) {
      return Promise.resolve();
    }
    try {
      const maybePromise = ext.storage.local.remove(key);
      if (maybePromise && typeof maybePromise.then === "function") {
        return maybePromise;
      }
      return new Promise((resolve) => {
        ext.storage.local.remove(key, () => resolve());
      });
    } catch {
      return Promise.resolve();
    }
  }

  function maskKey(key) {
    const clean = String(key || "").trim();
    if (!clean) return "";
    if (clean.length <= 12) return clean.slice(0, 4) + "...";
    return clean.slice(0, 10) + "..." + clean.slice(-4);
  }

  function clearCache() {
    memoryCache = { keyMarker: "", expiresAt: 0, payload: null };
    disputesCache = { keyMarker: "", expiresAt: 0, payload: null };
    perpsCache = { expiresAt: 0, payload: null };
  }

  async function fetchWithRetry(fetchImpl, url, init) {
    const first = await fetchImpl(url, init);
    if (first.status === 502 || first.status === 503 || first.status === 504) {
      await new Promise((r) => globalScope.setTimeout(r, 600));
      return fetchImpl(url, init);
    }
    return first;
  }

  function extractDisputeOpportunities(data) {
    if (!data || typeof data !== "object") return [];
    if (Array.isArray(data.opportunities)) return data.opportunities;
    if (Array.isArray(data.disputes)) return data.disputes;
    if (Array.isArray(data.items)) return data.items;
    return [];
  }

  async function fetchSignalsFromSharp({ forceRefresh = false, fetchImpl = globalScope.fetch } = {}) {
    const stored = await storageGet(STORAGE_KEY);
    const proKey = String(stored && stored[STORAGE_KEY] ? stored[STORAGE_KEY] : "").trim();
    const keyMarker = proKey ? "pro:" + proKey.slice(0, 16) + ":" + proKey.length : "free";
    const now = Date.now();

    if (!forceRefresh && memoryCache.payload && memoryCache.keyMarker === keyMarker && memoryCache.expiresAt > now) {
      return Object.assign({}, memoryCache.payload, { cached: true });
    }

    let proError = null;
    if (proKey) {
      try {
        const proRes = await fetchWithRetry(fetchImpl, PRO_SIGNALS_URL, {
          method: "GET",
          headers: {
            "Accept": "application/json",
            "Authorization": "Bearer " + proKey
          }
        });
        if (proRes.ok) {
          const data = await proRes.json();
          const normalized = {
            ok: true,
            tier: data.tier || "pro",
            proConfigured: true,
            proError: null,
            cached: false,
            fetchedAt: data.fetchedAt || new Date(now).toISOString(),
            generatedAt: data.generatedAt || new Date(now).toISOString(),
            stats: data.stats || null,
            signals: Array.isArray(data.signals) ? data.signals : [],
            upgrade: data.upgrade || null
          };
          memoryCache = { keyMarker, expiresAt: now + CACHE_TTL_MS, payload: normalized };
          return normalized;
        }
        proError = proRes.status === 401 || proRes.status === 403
          ? "Saved Pro key was rejected or expired. Showing free feed."
          : "Pro feed returned HTTP " + proRes.status + ". Showing free feed.";
      } catch {
        proError = "Could not reach Pro feed. Falling back to free feed.";
      }
    }

    try {
      const res = await fetchWithRetry(fetchImpl, FREE_SIGNALS_URL, {
        method: "GET",
        headers: {
          "Accept": "application/json"
        }
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        const errMsg = (errJson && errJson.error && errJson.error.message) || ("Sharp API returned HTTP " + res.status);
        if (memoryCache.payload && memoryCache.keyMarker === keyMarker) {
          return Object.assign({}, memoryCache.payload, { cached: true, stale: true, proError });
        }
        return {
          ok: false,
          tier: "free",
          proConfigured: Boolean(proKey),
          proError,
          upstreamStatus: res.status,
          error: errMsg,
          signals: []
        };
      }
      const data = await res.json();
      const normalized = {
        ok: true,
        tier: data.tier || "free",
        proConfigured: Boolean(proKey),
        proError,
        cached: false,
        fetchedAt: data.fetchedAt || new Date(now).toISOString(),
        generatedAt: data.generatedAt || new Date(now).toISOString(),
        stats: data.stats || null,
        signals: Array.isArray(data.signals) ? data.signals : [],
        upgrade: data.upgrade || null
      };
      memoryCache = { keyMarker, expiresAt: now + CACHE_TTL_MS, payload: normalized };
      return normalized;
    } catch (err) {
      if (memoryCache.payload && memoryCache.keyMarker === keyMarker) {
        return Object.assign({}, memoryCache.payload, { cached: true, stale: true, proError });
      }
      return {
        ok: false,
        tier: "free",
        proConfigured: Boolean(proKey),
        proError,
        error: (err && err.message) ? err.message : "Network error contacting Sharp API",
        signals: []
      };
    }
  }

  async function fetchDisputesFromSharp({ forceRefresh = false, fetchImpl = globalScope.fetch } = {}) {
    const stored = await storageGet(STORAGE_KEY);
    const proKey = String(stored && stored[STORAGE_KEY] ? stored[STORAGE_KEY] : "").trim();
    const keyMarker = proKey ? "pro:" + proKey.slice(0, 16) + ":" + proKey.length : "free";
    const now = Date.now();

    if (!forceRefresh && disputesCache.payload && disputesCache.keyMarker === keyMarker && disputesCache.expiresAt > now) {
      return Object.assign({}, disputesCache.payload, { cached: true });
    }

    let proError = null;
    if (proKey) {
      try {
        const proRes = await fetchWithRetry(fetchImpl, DISPUTES_URL, {
          method: "GET",
          headers: {
            "Accept": "application/json",
            "Authorization": "Bearer " + proKey
          }
        });
        if (proRes.ok) {
          const data = await proRes.json();
          const opportunities = extractDisputeOpportunities(data);
          const normalized = {
            ok: true,
            tier: data.tier || "pro",
            proConfigured: true,
            proError: null,
            cached: false,
            fetchedAt: data.fetchedAt || data.updatedAt || new Date(now).toISOString(),
            updatedAt: data.updatedAt || data.fetchedAt || new Date(now).toISOString(),
            summary: data.summary || null,
            count: Number.isFinite(Number(data.count)) ? Number(data.count) : opportunities.length,
            opportunities: opportunities,
            upgrade: data.upgrade || null
          };
          disputesCache = { keyMarker, expiresAt: now + DISPUTES_CACHE_TTL_MS, payload: normalized };
          return normalized;
        }
        proError = proRes.status === 401 || proRes.status === 403
          ? "Saved Pro key was rejected or expired. Showing free OracleWatch feed."
          : "OracleWatch Pro feed returned HTTP " + proRes.status + ". Showing free feed.";
      } catch {
        proError = "Could not reach OracleWatch Pro feed. Falling back to free feed.";
      }
    }

    try {
      const res = await fetchWithRetry(fetchImpl, DISPUTES_URL, {
        method: "GET",
        headers: {
          "Accept": "application/json"
        }
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        const errMsg = (errJson && errJson.error && errJson.error.message) || ("Sharp OracleWatch API returned HTTP " + res.status);
        if (disputesCache.payload && disputesCache.keyMarker === keyMarker) {
          return Object.assign({}, disputesCache.payload, { cached: true, stale: true, proError });
        }
        return {
          ok: false,
          tier: "free",
          proConfigured: Boolean(proKey),
          proError,
          upstreamStatus: res.status,
          error: errMsg,
          summary: null,
          count: 0,
          opportunities: []
        };
      }
      const data = await res.json();
      const opportunities = extractDisputeOpportunities(data);
      const normalized = {
        ok: true,
        tier: data.tier || "free",
        proConfigured: Boolean(proKey),
        proError,
        cached: false,
        fetchedAt: data.fetchedAt || data.updatedAt || new Date(now).toISOString(),
        updatedAt: data.updatedAt || data.fetchedAt || new Date(now).toISOString(),
        summary: data.summary || null,
        count: Number.isFinite(Number(data.count)) ? Number(data.count) : opportunities.length,
        opportunities: opportunities,
        upgrade: data.upgrade || null
      };
      disputesCache = { keyMarker, expiresAt: now + DISPUTES_CACHE_TTL_MS, payload: normalized };
      return normalized;
    } catch (err) {
      if (disputesCache.payload && disputesCache.keyMarker === keyMarker) {
        return Object.assign({}, disputesCache.payload, { cached: true, stale: true, proError });
      }
      return {
        ok: false,
        tier: "free",
        proConfigured: Boolean(proKey),
        proError,
        error: (err && err.message) ? err.message : "Network error contacting Sharp OracleWatch API",
        summary: null,
        count: 0,
        opportunities: []
      };
    }
  }

  async function fetchPerpsFromSharp({ forceRefresh = false, fetchImpl = globalScope.fetch } = {}) {
    const now = Date.now();
    if (!forceRefresh && perpsCache.payload && perpsCache.expiresAt > now) {
      return Object.assign({}, perpsCache.payload, { cached: true });
    }

    try {
      const res = await fetchWithRetry(fetchImpl, PERPS_URL, {
        method: "GET",
        headers: {
          "Accept": "application/json"
        }
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        const errMsg = (errJson && errJson.error && errJson.error.message) || ("Sharp Perps API returned HTTP " + res.status);
        if (perpsCache.payload) {
          return Object.assign({}, perpsCache.payload, { cached: true, stale: true });
        }
        return {
          ok: false,
          upstreamStatus: res.status,
          error: errMsg,
          totalMarkets: 0,
          stats: null,
          markets: []
        };
      }
      const data = await res.json();
      const markets = Array.isArray(data && data.markets) ? data.markets : [];
      const totalMarkets = Number.isFinite(Number(data && data.totalMarkets))
        ? Number(data.totalMarkets)
        : (data && data.stats && Number.isFinite(Number(data.stats.totalMarkets)) ? Number(data.stats.totalMarkets) : markets.length);
      const normalized = {
        ok: true,
        cached: false,
        stale: Boolean(data && data.stale),
        fetchedAt: (data && data.fetchedAt) || new Date(now).toISOString(),
        totalMarkets: totalMarkets,
        stats: (data && data.stats) || null,
        markets: markets
      };
      perpsCache = { expiresAt: now + PERPS_CACHE_TTL_MS, payload: normalized };
      return normalized;
    } catch (err) {
      if (perpsCache.payload) {
        return Object.assign({}, perpsCache.payload, { cached: true, stale: true });
      }
      return {
        ok: false,
        error: (err && err.message) ? err.message : "Network error contacting Sharp Perps API",
        totalMarkets: 0,
        stats: null,
        markets: []
      };
    }
  }

  async function handleMessage(message) {
    if (!message || typeof message !== "object") {
      return { ok: false, error: "Invalid message" };
    }
    if (message.type === "SHARP_GET_SIGNALS") {
      return fetchSignalsFromSharp({ forceRefresh: Boolean(message.forceRefresh) });
    }
    if (message.type === "SHARP_GET_DISPUTES") {
      return fetchDisputesFromSharp({ forceRefresh: Boolean(message.forceRefresh) });
    }
    if (message.type === "SHARP_GET_PERPS") {
      return fetchPerpsFromSharp({ forceRefresh: Boolean(message.forceRefresh) });
    }
    if (message.type === "SHARP_SET_PRO_KEY") {
      const cleanKey = String(message.key || "").trim();
      if (cleanKey) {
        await storageSet({ [STORAGE_KEY]: cleanKey });
      } else {
        await storageRemove(STORAGE_KEY);
      }
      clearCache();
      const refreshed = await fetchSignalsFromSharp({ forceRefresh: true });
      return Object.assign({}, refreshed, {
        hasKey: Boolean(cleanKey),
        keyMasked: maskKey(cleanKey)
      });
    }
    if (message.type === "SHARP_GET_PRO_KEY") {
      const stored = await storageGet(STORAGE_KEY);
      const key = String(stored && stored[STORAGE_KEY] ? stored[STORAGE_KEY] : "").trim();
      return {
        ok: true,
        hasKey: Boolean(key),
        keyMasked: maskKey(key)
      };
    }
    return { ok: false, error: "Unknown message type" };
  }

  if (ext && ext.runtime && ext.runtime.onMessage) {
    ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      handleMessage(message)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: (err && err.message) || "Background error" }));
      return true;
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      API_BASE,
      FREE_SIGNALS_URL,
      PRO_SIGNALS_URL,
      DISPUTES_URL,
      PERPS_URL,
      CACHE_TTL_MS,
      DISPUTES_CACHE_TTL_MS,
      PERPS_CACHE_TTL_MS,
      maskKey,
      clearCache,
      fetchSignalsFromSharp,
      fetchDisputesFromSharp,
      fetchPerpsFromSharp,
      handleMessage
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
