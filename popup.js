"use strict";

(function initSharpPopup(globalScope) {
  const ext = globalScope.browser || globalScope.chrome || null;

  function sendRuntimeMessage(msg) {
    return new Promise((resolve) => {
      if (!ext || !ext.runtime || !ext.runtime.sendMessage) {
        resolve({ ok: false, error: "Extension runtime unavailable" });
        return;
      }
      try {
        const maybePromise = ext.runtime.sendMessage(msg);
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(resolve).catch((err) => resolve({ ok: false, error: err && err.message }));
          return;
        }
        ext.runtime.sendMessage(msg, (response) => resolve(response || { ok: false, error: "No response" }));
      } catch (err) {
        resolve({ ok: false, error: (err && err.message) || "Message failed" });
      }
    });
  }

  function formatUsd(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "$0";
    if (n >= 1000000) return "$" + (n / 1000000).toFixed(2) + "M";
    if (n >= 1000) return "$" + (n / 1000).toFixed(1) + "K";
    return "$" + Math.round(n).toLocaleString("en-US");
  }

  function safePolymarketUrl(slug) {
    const clean = String(slug || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
    if (!clean) return "https://polymarket.com";
    return "https://polymarket.com/event/" + encodeURIComponent(clean);
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function renderSignals(container, signals) {
    clearChildren(container);
    const top5 = (Array.isArray(signals) ? signals : []).slice(0, 5);
    if (!top5.length) {
      const empty = document.createElement("div");
      empty.className = "status";
      empty.textContent = "No active whale or cluster signals right now.";
      container.appendChild(empty);
      return;
    }

    top5.forEach((sig) => {
      const slug = sig.slug || (sig.market && sig.market.slug) || "";
      const item = document.createElement("a");
      item.className = "sig-item";
      item.setAttribute("href", safePolymarketUrl(slug));
      item.setAttribute("target", "_blank");
      item.setAttribute("rel", "noopener noreferrer");

      const head = document.createElement("div");
      head.className = "sig-head";

      const scoreSpan = document.createElement("span");
      scoreSpan.className = "sig-score";
      scoreSpan.textContent = "SCORE " + Math.round(Number(sig.sharpScore) || 0) + "/100";
      head.appendChild(scoreSpan);

      const side = String(sig.side || "").toUpperCase();
      const sideSpan = document.createElement("span");
      sideSpan.className = side === "BUY" ? "sig-buy" : "sig-sell";
      sideSpan.textContent = side + (sig.outcome ? " · " + String(sig.outcome) : "");
      head.appendChild(sideSpan);
      item.appendChild(head);

      const q = document.createElement("p");
      q.className = "sig-q";
      q.textContent = String(sig.question || (sig.market && sig.market.question) || slug || "Polymarket Signal");
      item.appendChild(q);

      const wCount = Math.max(1, Number(sig.walletCount) || 1);
      const meta = document.createElement("div");
      meta.className = "sig-meta";
      meta.textContent =
        formatUsd(sig.notionalUsd) +
        " · " +
        wCount +
        (wCount === 1 ? " wallet" : " wallets") +
        (Array.isArray(sig.flags) && sig.flags.length ? " · " + sig.flags[0].replace(/_/g, " ") : "");
      item.appendChild(meta);

      container.appendChild(item);
    });
  }

  function init() {
    const listEl = document.getElementById("signals-list");
    const tierEl = document.getElementById("tier-badge");
    const refreshBtn = document.getElementById("refresh-btn");
    const keyInput = document.getElementById("pro-key-input");
    const saveBtn = document.getElementById("save-key-btn");
    const clearBtn = document.getElementById("clear-key-btn");
    const keyStatusEl = document.getElementById("key-status");

    async function loadSignals(forceRefresh) {
      if (refreshBtn) refreshBtn.disabled = true;
      const res = await sendRuntimeMessage({ type: "SHARP_GET_SIGNALS", forceRefresh: Boolean(forceRefresh) });
      if (refreshBtn) refreshBtn.disabled = false;
      if (!res || !res.ok) {
        if (listEl) {
          clearChildren(listEl);
          const err = document.createElement("div");
          err.className = "status err";
          err.textContent = (res && res.error) || "Failed to load Sharp signals.";
          listEl.appendChild(err);
        }
        return;
      }
      if (tierEl) tierEl.textContent = res.tier === "pro" ? "PRO" : "FREE";
      if (listEl) renderSignals(listEl, res.signals);
      if (res.proError && keyStatusEl) {
        keyStatusEl.className = "status err";
        keyStatusEl.textContent = res.proError;
      }
    }

    async function loadKeyStatus() {
      const res = await sendRuntimeMessage({ type: "SHARP_GET_PRO_KEY" });
      if (res && res.hasKey && keyStatusEl) {
        keyStatusEl.className = "status ok";
        keyStatusEl.textContent = "Pro key active (" + res.keyMasked + ")";
      }
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => loadSignals(true));
    }
    if (saveBtn) {
      saveBtn.addEventListener("click", async () => {
        const key = String(keyInput ? keyInput.value : "").trim();
        if (!key) {
          if (keyStatusEl) {
            keyStatusEl.className = "status err";
            keyStatusEl.textContent = "Paste your sharp_... key first.";
          }
          return;
        }
        const res = await sendRuntimeMessage({ type: "SHARP_SET_PRO_KEY", key });
        if (keyInput) keyInput.value = "";
        if (tierEl) tierEl.textContent = res && res.tier === "pro" ? "PRO" : "FREE";
        if (listEl && res && res.ok) renderSignals(listEl, res.signals);
        if (keyStatusEl) {
          if (res && res.proError) {
            keyStatusEl.className = "status err";
            keyStatusEl.textContent = res.proError;
          } else {
            keyStatusEl.className = "status ok";
            keyStatusEl.textContent = "Pro key saved (" + (res.keyMasked || "active") + ")";
          }
        }
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        const res = await sendRuntimeMessage({ type: "SHARP_SET_PRO_KEY", key: "" });
        if (keyInput) keyInput.value = "";
        if (tierEl) tierEl.textContent = "FREE";
        if (listEl && res && res.ok) renderSignals(listEl, res.signals);
        if (keyStatusEl) {
          keyStatusEl.className = "status";
          keyStatusEl.textContent = "Pro key cleared. Showing free live feed.";
        }
      });
    }

    loadKeyStatus();
    loadSignals(false);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
      init();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
