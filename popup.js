"use strict";

(function initSharpPopup(globalScope) {
  const ext = globalScope.browser || globalScope.chrome || null;
  const ORACLEWATCH_URL = "https://sharp.monis.dpdns.org/#oraclewatch";
  const PERPS_BASE_URL = "https://sharp.monis.dpdns.org/perps";
  const PERPS_TAB_URL = "https://sharp.monis.dpdns.org/?tab=perps";
  const COPY_WHALES_URL = "https://sharp.monis.dpdns.org/copy-whales";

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

  function safePerpUrl(symbol) {
    const clean = String(symbol || "").trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "");
    if (!clean) return PERPS_BASE_URL;
    return PERPS_BASE_URL + "/" + encodeURIComponent(clean);
  }

  function formatApr(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "0.0% APR";
    const sign = n > 0 ? "+" : "";
    return sign + n.toFixed(1) + "% APR";
  }

  function formatPrice(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return "—";
    if (n >= 1000) return "$" + Math.round(n).toLocaleString("en-US");
    if (n >= 1) return "$" + n.toFixed(2);
    return "$" + n.toFixed(4);
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function getDisputeStatus(item) {
    if (!item || typeof item !== "object") return "disputed";
    const raw = String(item.status || item.umaResolutionStatus || "").trim().toLowerCase();
    return raw === "proposed" ? "proposed" : "disputed";
  }

  function getDisputeTensionScore(item) {
    if (!item || typeof item !== "object") return 0;
    const raw = item.tensionScore !== undefined && item.tensionScore !== null
      ? Number(item.tensionScore)
      : Number(item.disputeScore);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(100, Math.round(raw)));
  }

  function getDisputeVolumeUsd(item) {
    if (!item || typeof item !== "object") return 0;
    const raw = item.volumeUsd !== undefined && item.volumeUsd !== null
      ? Number(item.volumeUsd)
      : Number(item.volume);
    return Number.isFinite(raw) ? raw : 0;
  }

  function formatDisputeCounts(item) {
    const history = Array.isArray(item && item.umaResolutionStatuses) ? item.umaResolutionStatuses : [];
    let disputes = Number(item && item.disputeRounds);
    if (!Number.isFinite(disputes)) {
      disputes = history.filter((s) => String(s).toLowerCase() === "disputed").length;
    }
    let proposals = Number(item && item.proposalCount);
    if (!Number.isFinite(proposals)) {
      proposals = history.filter((s) => String(s).toLowerCase() === "proposed").length;
    }
    disputes = Math.max(0, Math.round(disputes));
    proposals = Math.max(0, Math.round(proposals));
    return (
      disputes + (disputes === 1 ? " dispute" : " disputes") +
      " · " +
      proposals + (proposals === 1 ? " proposal" : " proposals")
    );
  }

  function renderSignals(container, signals, doc) {
    const d = doc || document;
    clearChildren(container);
    const top5 = (Array.isArray(signals) ? signals : []).slice(0, 5);
    if (!top5.length) {
      const empty = d.createElement("div");
      empty.className = "status";
      empty.textContent = "No active whale or cluster signals right now.";
      container.appendChild(empty);
      return;
    }

    top5.forEach((sig) => {
      const slug = sig.slug || (sig.market && sig.market.slug) || "";
      const item = d.createElement("a");
      item.className = "sig-item";
      item.setAttribute("href", safePolymarketUrl(slug));
      item.setAttribute("target", "_blank");
      item.setAttribute("rel", "noopener noreferrer");

      const head = d.createElement("div");
      head.className = "sig-head";

      const scoreSpan = d.createElement("span");
      scoreSpan.className = "sig-score";
      scoreSpan.textContent = "SCORE " + Math.round(Number(sig.sharpScore) || 0) + "/100";
      head.appendChild(scoreSpan);

      const side = String(sig.side || "").toUpperCase();
      const sideSpan = d.createElement("span");
      sideSpan.className = side === "BUY" ? "sig-buy" : "sig-sell";
      sideSpan.textContent = side + (sig.outcome ? " · " + String(sig.outcome) : "");
      head.appendChild(sideSpan);
      item.appendChild(head);

      const q = d.createElement("p");
      q.className = "sig-q";
      q.textContent = String(sig.question || (sig.market && sig.market.question) || slug || "Polymarket Signal");
      item.appendChild(q);

      const wCount = Math.max(1, Number(sig.walletCount) || 1);
      const meta = d.createElement("div");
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

  function renderDisputes(container, opportunities, doc) {
    const d = doc || document;
    clearChildren(container);
    const top = (Array.isArray(opportunities) ? opportunities : []).slice(0, 6);
    if (!top.length) {
      const empty = d.createElement("div");
      empty.className = "status";
      empty.textContent = "No active UMA disputes or 2h challenge windows right now.";
      container.appendChild(empty);
      return;
    }

    top.forEach((opp) => {
      const status = getDisputeStatus(opp);
      const tension = getDisputeTensionScore(opp);
      const slug = opp.slug || "";
      const item = d.createElement("a");
      item.className = "uma-item " + status;
      item.setAttribute("href", safePolymarketUrl(slug));
      item.setAttribute("target", "_blank");
      item.setAttribute("rel", "noopener noreferrer");

      const head = d.createElement("div");
      head.className = "sig-head";

      const badge = d.createElement("span");
      badge.className = "uma-pill " + status;
      badge.textContent = status === "disputed" ? "DISPUTED" : "PROPOSED · 2H";
      head.appendChild(badge);

      const tensionSpan = d.createElement("span");
      tensionSpan.className = "uma-tension";
      tensionSpan.textContent = "TENSION " + tension + "/100";
      head.appendChild(tensionSpan);
      item.appendChild(head);

      const q = d.createElement("p");
      q.className = "sig-q";
      q.textContent = String(opp.question || slug || "Polymarket UMA Market");
      item.appendChild(q);

      const spreadVal = Number(opp.challengeSpreadPct);
      const metaParts = [
        formatUsd(getDisputeVolumeUsd(opp)) + " vol",
        formatDisputeCounts(opp)
      ];
      if (Number.isFinite(spreadVal)) {
        metaParts.push(spreadVal.toFixed(1) + "% spread");
      }
      const meta = d.createElement("div");
      meta.className = "sig-meta";
      meta.textContent = metaParts.join(" · ");
      item.appendChild(meta);

      container.appendChild(item);
    });
  }

  function renderPerps(container, markets, doc) {
    const d = doc || document;
    clearChildren(container);
    const list = (Array.isArray(markets) ? markets : []).slice(0, 12);
    if (!list.length) {
      const empty = d.createElement("div");
      empty.className = "status";
      empty.textContent = "No live Polymarket Perps markets available right now.";
      container.appendChild(empty);
      return;
    }

    list.forEach((mkt) => {
      const symbol = String((mkt && (mkt.symbol || mkt.displaySymbol)) || "").trim();
      const item = d.createElement("a");
      item.className = "perp-item";
      item.setAttribute("href", safePerpUrl(symbol));
      item.setAttribute("target", "_blank");
      item.setAttribute("rel", "noopener noreferrer");

      const head = d.createElement("div");
      head.className = "sig-head";

      const leftWrap = d.createElement("span");
      const symSpan = d.createElement("span");
      symSpan.className = "perp-sym";
      symSpan.textContent = symbol || "PERP-USD";
      leftWrap.appendChild(symSpan);

      const catRaw = String((mkt && mkt.category) || "").trim();
      if (catRaw) {
        const catSpan = d.createElement("span");
        catSpan.className = "perp-cat";
        catSpan.textContent = catRaw.replace(/_/g, "-");
        leftWrap.appendChild(catSpan);
      }
      head.appendChild(leftWrap);

      const aprNum = Number(mkt && mkt.fundingAprPct);
      const aprSpan = d.createElement("span");
      aprSpan.className = Number.isFinite(aprNum) && aprNum < 0 ? "perp-apr-neg" : "perp-apr-pos";
      aprSpan.textContent = formatApr(aprNum);
      head.appendChild(aprSpan);
      item.appendChild(head);

      const metaParts = [
        "OI " + formatUsd(mkt && mkt.oiUsd),
        "Mark " + formatPrice(mkt && mkt.markPrice)
      ];
      const lev = Number(mkt && mkt.maxLeverage);
      if (Number.isFinite(lev) && lev > 0) {
        metaParts.push(Math.round(lev) + "x max");
      }
      const meta = d.createElement("div");
      meta.className = "sig-meta";
      meta.textContent = metaParts.join(" · ");
      item.appendChild(meta);

      container.appendChild(item);
    });
  }

  function init() {
    const listEl = document.getElementById("signals-list");
    const perpsListEl = document.getElementById("perps-list");
    const perpsSummaryEl = document.getElementById("perps-summary");
    const disputesListEl = document.getElementById("disputes-list");
    const disputesSummaryEl = document.getElementById("disputes-summary");
    const whalesCountEl = document.getElementById("whales-count");
    const perpsCountEl = document.getElementById("perps-count");
    const umaCountEl = document.getElementById("uma-count");
    const tabWhalesBtn = document.getElementById("tab-whales");
    const tabPerpsBtn = document.getElementById("tab-perps");
    const tabUmaBtn = document.getElementById("tab-oraclewatch");
    const panelWhales = document.getElementById("panel-whales");
    const panelPerps = document.getElementById("panel-perps");
    const panelUma = document.getElementById("panel-oraclewatch");
    const tierEl = document.getElementById("tier-badge");
    const refreshBtn = document.getElementById("refresh-btn");
    const keyInput = document.getElementById("pro-key-input");
    const saveBtn = document.getElementById("save-key-btn");
    const clearBtn = document.getElementById("clear-key-btn");
    const keyStatusEl = document.getElementById("key-status");

    function setActiveTab(tabName) {
      const isWhales = tabName === "whales";
      const isPerps = tabName === "perps";
      const isUma = tabName === "oraclewatch";
      if (tabWhalesBtn) {
        tabWhalesBtn.classList.toggle("active", isWhales);
        tabWhalesBtn.setAttribute("aria-selected", isWhales ? "true" : "false");
      }
      if (tabPerpsBtn) {
        tabPerpsBtn.classList.toggle("active", isPerps);
        tabPerpsBtn.setAttribute("aria-selected", isPerps ? "true" : "false");
      }
      if (tabUmaBtn) {
        tabUmaBtn.classList.toggle("active", isUma);
        tabUmaBtn.setAttribute("aria-selected", isUma ? "true" : "false");
      }
      if (panelWhales) panelWhales.classList.toggle("hidden", !isWhales);
      if (panelPerps) panelPerps.classList.toggle("hidden", !isPerps);
      if (panelUma) panelUma.classList.toggle("hidden", !isUma);
    }

    if (tabWhalesBtn) {
      tabWhalesBtn.addEventListener("click", () => setActiveTab("whales"));
    }
    if (tabPerpsBtn) {
      tabPerpsBtn.addEventListener("click", () => setActiveTab("perps"));
    }
    if (tabUmaBtn) {
      tabUmaBtn.addEventListener("click", () => setActiveTab("oraclewatch"));
    }

    function updatePerpsUi(res) {
      if (!res || !res.ok) {
        if (perpsSummaryEl) perpsSummaryEl.classList.add("hidden");
        if (perpsListEl) {
          clearChildren(perpsListEl);
          const err = document.createElement("div");
          err.className = "status err";
          err.textContent = (res && res.error) || "Failed to load Polymarket Perps.";
          perpsListEl.appendChild(err);
        }
        return;
      }
      const list = Array.isArray(res.markets) ? res.markets : [];
      const stats = res.stats || null;
      const totalCount = Number.isFinite(Number(res.totalMarkets)) && Number(res.totalMarkets) > 0
        ? Number(res.totalMarkets)
        : (stats && Number.isFinite(Number(stats.totalMarkets)) ? Number(stats.totalMarkets) : list.length);
      if (perpsCountEl && totalCount > 0) {
        perpsCountEl.textContent = String(totalCount);
      }
      if (perpsSummaryEl) {
        if (stats) {
          const parts = [totalCount + " Perps"];
          if (Number.isFinite(Number(stats.totalOiUsd))) {
            parts.push(formatUsd(stats.totalOiUsd) + " OI");
          }
          if (stats.topAbsAprSymbol && Number.isFinite(Number(stats.topAbsAprPct))) {
            parts.push("Top " + String(stats.topAbsAprSymbol) + " " + formatApr(stats.topAbsAprPct));
          }
          perpsSummaryEl.textContent = parts.join(" · ");
          perpsSummaryEl.classList.remove("hidden");
        } else {
          perpsSummaryEl.classList.add("hidden");
        }
      }
      if (perpsListEl) renderPerps(perpsListEl, list);
    }

    function updateDisputesUi(res) {
      if (!res || !res.ok) {
        if (disputesSummaryEl) disputesSummaryEl.classList.add("hidden");
        if (disputesListEl) {
          clearChildren(disputesListEl);
          const err = document.createElement("div");
          err.className = "status err";
          err.textContent = (res && res.error) || "Failed to load OracleWatch UMA disputes.";
          disputesListEl.appendChild(err);
        }
        return;
      }
      const list = Array.isArray(res.opportunities) ? res.opportunities : [];
      const summary = res.summary || null;
      if (umaCountEl) {
        const totalAvailable = summary && Number.isFinite(Number(summary.available))
          ? Number(summary.available)
          : list.length;
        umaCountEl.textContent = String(totalAvailable);
      }
      if (disputesSummaryEl) {
        if (summary) {
          const dCount = Number(summary.disputedCount) || 0;
          const pCount = Number(summary.proposedCount) || 0;
          const volStr = formatUsd(summary.totalVolumeUsd || 0);
          disputesSummaryEl.textContent = dCount + " Disputed · " + pCount + " Proposed (2h) · " + volStr + " Vol";
          disputesSummaryEl.classList.remove("hidden");
        } else {
          disputesSummaryEl.classList.add("hidden");
        }
      }
      if (disputesListEl) renderDisputes(disputesListEl, list);
    }

    async function loadAll(forceRefresh) {
      if (refreshBtn) refreshBtn.disabled = true;
      const flag = Boolean(forceRefresh);
      const [sigRes, perpsRes, dispRes] = await Promise.all([
        sendRuntimeMessage({ type: "SHARP_GET_SIGNALS", forceRefresh: flag }),
        sendRuntimeMessage({ type: "SHARP_GET_PERPS", forceRefresh: flag }),
        sendRuntimeMessage({ type: "SHARP_GET_DISPUTES", forceRefresh: flag })
      ]);
      if (refreshBtn) refreshBtn.disabled = false;
      if (!sigRes || !sigRes.ok) {
        if (listEl) {
          clearChildren(listEl);
          const err = document.createElement("div");
          err.className = "status err";
          err.textContent = (sigRes && sigRes.error) || "Failed to load Sharp signals.";
          listEl.appendChild(err);
        }
      } else {
        if (tierEl) tierEl.textContent = sigRes.tier === "pro" ? "PRO" : "FREE";
        if (whalesCountEl) whalesCountEl.textContent = String(Array.isArray(sigRes.signals) ? sigRes.signals.length : 0);
        if (listEl) renderSignals(listEl, sigRes.signals);
        if (sigRes.proError && keyStatusEl) {
          keyStatusEl.className = "status err";
          keyStatusEl.textContent = sigRes.proError;
        }
      }
      updatePerpsUi(perpsRes);
      updateDisputesUi(dispRes);
    }

    async function loadKeyStatus() {
      const res = await sendRuntimeMessage({ type: "SHARP_GET_PRO_KEY" });
      if (res && res.hasKey && keyStatusEl) {
        keyStatusEl.className = "status ok";
        keyStatusEl.textContent = "Pro key active (" + res.keyMasked + ")";
      }
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => loadAll(true));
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
        if (listEl && res && res.ok) {
          if (whalesCountEl) whalesCountEl.textContent = String(Array.isArray(res.signals) ? res.signals.length : 0);
          renderSignals(listEl, res.signals);
        }
        const dispRes = await sendRuntimeMessage({ type: "SHARP_GET_DISPUTES", forceRefresh: true });
        updateDisputesUi(dispRes);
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
        if (listEl && res && res.ok) {
          if (whalesCountEl) whalesCountEl.textContent = String(Array.isArray(res.signals) ? res.signals.length : 0);
          renderSignals(listEl, res.signals);
        }
        const dispRes = await sendRuntimeMessage({ type: "SHARP_GET_DISPUTES", forceRefresh: true });
        updateDisputesUi(dispRes);
        if (keyStatusEl) {
          keyStatusEl.className = "status";
          keyStatusEl.textContent = "Pro key cleared. Showing free live feed.";
        }
      });
    }

    loadKeyStatus();
    loadAll(false);
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      ORACLEWATCH_URL,
      PERPS_BASE_URL,
      PERPS_TAB_URL,
      COPY_WHALES_URL,
      formatUsd,
      formatApr,
      formatPrice,
      safePolymarketUrl,
      safePerpUrl,
      getDisputeStatus,
      getDisputeTensionScore,
      getDisputeVolumeUsd,
      formatDisputeCounts,
      renderSignals,
      renderPerps,
      renderDisputes
    };
  } else if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
      init();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
