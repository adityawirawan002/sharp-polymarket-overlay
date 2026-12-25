"use strict";

(function initSharpContent(globalScope) {
  const SHARP_URL = "https://sharp.monis.dpdns.org";
  const ORACLEWATCH_URL = SHARP_URL + "/#oraclewatch";
  const COPY_WHALES_URL = SHARP_URL + "/copy-whales";
  const PERPS_URL = SHARP_URL + "/perps";
  const OVERLAY_ID = "sharp-polymarket-overlay";

  const STOP_WORDS = new Set([
    "the", "and", "for", "with", "that", "this", "from", "into", "will", "what",
    "when", "where", "which", "who", "whom", "whose", "why", "how", "are", "was",
    "were", "been", "being", "have", "has", "had", "does", "did", "can", "could",
    "should", "would", "may", "might", "must", "not", "yes", "no", "over", "under",
    "more", "less", "than", "before", "after", "during", "between", "about",
    "polymarket", "market", "markets", "event", "events", "odds", "bet", "betting",
    "prediction", "predictions", "vs", "versus", "game", "match", "bo3", "bo5"
  ]);

  function normalizeSlug(raw) {
    return String(raw || "")
      .toLowerCase()
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-");
  }

  function tokenize(text) {
    const words = String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
    return Array.from(new Set(words));
  }

  function extractMarketContext(loc, doc) {
    const pathname = String((loc && loc.pathname) || "/");
    const parts = pathname.split("/").filter(Boolean);
    let slug = "";
    let isMarketPage = false;

    if ((parts[0] === "event" || parts[0] === "market") && parts[1]) {
      slug = normalizeSlug(decodeURIComponentSafe(parts[1]));
      isMarketPage = true;
    }

    let title = "";
    if (doc) {
      const h1 = doc.querySelector ? doc.querySelector("h1") : null;
      if (h1 && h1.textContent && h1.textContent.trim().length >= 4) {
        title = h1.textContent.trim();
      } else if (doc.querySelector) {
        const og = doc.querySelector('meta[property="og:title"]');
        const ogContent = og && og.getAttribute ? og.getAttribute("content") : "";
        if (ogContent) title = ogContent.trim();
      }
      if (!title && doc.title) {
        title = String(doc.title)
          .replace(/\s*[|\-–]\s*Polymarket.*$/i, "")
          .trim();
      }
    }

    return { pathname, slug, title, isMarketPage };
  }

  function decodeURIComponentSafe(val) {
    try {
      return decodeURIComponent(val);
    } catch {
      return String(val || "");
    }
  }

  function extractSlugFromUrl(urlStr) {
    const raw = String(urlStr || "");
    const match = raw.match(/\/(?:event|market)\/([^/?#]+)/i);
    return match && match[1] ? normalizeSlug(decodeURIComponentSafe(match[1])) : "";
  }

  function scoreSignalMatch(signal, context) {
    if (!signal || typeof signal !== "object") return 0;
    const pageSlug = normalizeSlug(context && context.slug);
    const pageTitle = String((context && context.title) || "");
    const sigSlug = normalizeSlug(
      signal.slug || (signal.market && signal.market.slug) || extractSlugFromUrl(signal.url) || ""
    );
    const sigQuestion = String(signal.question || (signal.market && signal.market.question) || "");

    if (pageSlug && sigSlug) {
      if (pageSlug === sigSlug) return 1.0;
      if (pageSlug.length >= 6 && sigSlug.length >= 6) {
        if (pageSlug.includes(sigSlug) || sigSlug.includes(pageSlug)) {
          return 0.88;
        }
      }
    }

    const pageTokens = tokenize(pageSlug.replace(/-/g, " ") + " " + pageTitle);
    const sigTokens = tokenize(sigSlug.replace(/-/g, " ") + " " + sigQuestion);
    if (!pageTokens.length || !sigTokens.length) return 0;

    const sigSet = new Set(sigTokens);
    let overlap = 0;
    for (let i = 0; i < pageTokens.length; i++) {
      if (sigSet.has(pageTokens[i])) overlap++;
    }
    if (overlap === 0) return 0;

    const denom = Math.min(pageTokens.length, sigTokens.length);
    const union = new Set(pageTokens.concat(sigTokens)).size;
    const containment = overlap / Math.max(1, denom);
    const jaccard = overlap / Math.max(1, union);

    if (overlap === 1 && denom > 2) {
      return Number((jaccard * 0.45).toFixed(4));
    }
    return Number(((containment * 0.65) + (jaccard * 0.35)).toFixed(4));
  }

  function matchSignalsToMarket(signals, context) {
    const list = Array.isArray(signals) ? signals : [];
    if (!list.length) {
      return { matched: false, matchScore: 0, signal: null, matches: [] };
    }

    const rankedBySharp = list.slice().sort((a, b) => (Number(b.sharpScore) || 0) - (Number(a.sharpScore) || 0));
    const isMarketPage = Boolean(context && (context.isMarketPage || context.slug || context.title));

    if (isMarketPage) {
      const scored = list
        .map((sig) => ({ signal: sig, matchScore: scoreSignalMatch(sig, context) }))
        .filter((entry) => entry.matchScore >= 0.42)
        .sort((a, b) => {
          if (Math.abs(b.matchScore - a.matchScore) > 0.08) {
            return b.matchScore - a.matchScore;
          }
          return (Number(b.signal.sharpScore) || 0) - (Number(a.signal.sharpScore) || 0);
        });

      if (scored.length) {
        return {
          matched: true,
          matchScore: scored[0].matchScore,
          signal: scored[0].signal,
          matches: scored.map((s) => s.signal)
        };
      }
    }

    return {
      matched: false,
      matchScore: 0,
      signal: rankedBySharp[0],
      matches: []
    };
  }

  function getDisputeStatus(item) {
    if (!item || typeof item !== "object") return "";
    const raw = String(item.status || item.umaResolutionStatus || "").trim().toLowerCase();
    if (raw === "disputed") return "disputed";
    if (raw === "proposed") return "proposed";
    return "";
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

  function getDisputeCounts(item) {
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
    return { disputes, proposals };
  }

  function formatDisputeCounts(item) {
    const counts = getDisputeCounts(item);
    const dLabel = counts.disputes + (counts.disputes === 1 ? " dispute" : " disputes");
    const pLabel = counts.proposals + (counts.proposals === 1 ? " proposal" : " proposals");
    return dLabel + " · " + pLabel;
  }

  function matchDisputeToMarket(disputes, context) {
    const list = Array.isArray(disputes) ? disputes : [];
    const isMarketPage = Boolean(context && (context.isMarketPage || context.slug || context.title));
    if (!list.length || !isMarketPage) {
      return { matched: false, matchScore: 0, dispute: null, matches: [] };
    }

    const scored = list
      .filter((item) => {
        const st = getDisputeStatus(item);
        return st === "disputed" || st === "proposed";
      })
      .map((item) => ({ dispute: item, matchScore: scoreSignalMatch(item, context) }))
      .filter((entry) => entry.matchScore >= 0.42)
      .sort((a, b) => {
        if (Math.abs(b.matchScore - a.matchScore) > 0.08) {
          return b.matchScore - a.matchScore;
        }
        const aDisp = getDisputeStatus(a.dispute) === "disputed" ? 1 : 0;
        const bDisp = getDisputeStatus(b.dispute) === "disputed" ? 1 : 0;
        if (bDisp !== aDisp) return bDisp - aDisp;
        const scoreDiff = getDisputeTensionScore(b.dispute) - getDisputeTensionScore(a.dispute);
        if (scoreDiff !== 0) return scoreDiff;
        return getDisputeVolumeUsd(b.dispute) - getDisputeVolumeUsd(a.dispute);
      });

    if (!scored.length) {
      return { matched: false, matchScore: 0, dispute: null, matches: [] };
    }

    return {
      matched: true,
      matchScore: scored[0].matchScore,
      dispute: scored[0].dispute,
      matches: scored.map((entry) => entry.dispute)
    };
  }

  function formatUsd(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "$0";
    if (n >= 1000000) return "$" + (n / 1000000).toFixed(2) + "M";
    if (n >= 1000) return "$" + (n / 1000).toFixed(1) + "K";
    return "$" + Math.round(n).toLocaleString("en-US");
  }

  function formatFlagLabel(flag) {
    return String(flag || "")
      .replace(/_/g, " ")
      .trim();
  }

  function buildQuickTradeUrl(context, match) {
    const rawSlug =
      (context && context.isMarketPage && context.slug) ||
      (match && match.signal && match.signal.slug) ||
      "";
    const slug = normalizeSlug(rawSlug);
    return slug ? SHARP_URL + "/?slug=" + encodeURIComponent(slug) : SHARP_URL + "/";
  }

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function renderOverlayContent(doc, root, state) {
    clearChildren(root);

    const match = state.match || { matched: false, signal: null };
    const sig = match.signal;
    const disputeMatch = state.disputeMatch || { matched: false, dispute: null };
    const activeDispute = disputeMatch.matched && disputeMatch.dispute ? disputeMatch.dispute : null;
    const disputeStatus = activeDispute ? getDisputeStatus(activeDispute) : "";
    const disputeTension = activeDispute ? getDisputeTensionScore(activeDispute) : 0;
    const score = sig ? Math.max(0, Math.min(100, Math.round(Number(sig.sharpScore) || 0))) : 0;
    const side = sig && sig.side ? String(sig.side).toUpperCase() : "WAIT";
    const collapsed = Boolean(state.collapsed);

    if (collapsed) {
      const pillClass = activeDispute
        ? "sharp-pill sharp-pill-uma-" + disputeStatus
        : "sharp-pill";
      const pill = el(doc, "button", pillClass);
      pill.setAttribute("type", "button");
      pill.setAttribute("aria-label", "Expand Sharp Polymarket Overlay");
      pill.appendChild(
        el(doc, "span", activeDispute ? "sharp-dot sharp-dot-uma-" + disputeStatus : "sharp-dot")
      );
      pill.appendChild(el(doc, "span", "sharp-brand", "SHARP"));
      let summary;
      if (activeDispute) {
        summary = (disputeStatus === "disputed" ? "UMA DISPUTED " : "UMA PROPOSED ") + disputeTension + "/100";
      } else if (sig) {
        summary = (match.matched ? "MATCH " : "LIVE ") + score + "/100 · " + side;
      } else {
        summary = state.loading ? "LOADING..." : "RADAR";
      }
      pill.appendChild(el(doc, "span", "sharp-pill-score", summary));
      if (typeof state.onToggle === "function") {
        pill.addEventListener("click", state.onToggle);
      }
      root.appendChild(pill);
      return root;
    }

    const card = el(doc, "section", "sharp-card");
    card.setAttribute("aria-label", "Sharp Polymarket Whale & Cluster Radar");

    // Header
    const header = el(doc, "div", "sharp-header");
    const headerLeft = el(doc, "div", "sharp-header-left");
    headerLeft.appendChild(el(doc, "span", "sharp-dot"));
    headerLeft.appendChild(el(doc, "span", "sharp-brand", "SHARP RADAR"));
    headerLeft.appendChild(el(doc, "span", "sharp-tier", state.tier === "pro" ? "PRO" : "FREE"));
    header.appendChild(headerLeft);

    const actions = el(doc, "div", "sharp-header-actions");
    const refreshBtn = el(doc, "button", "sharp-icon-btn", "↻");
    refreshBtn.setAttribute("type", "button");
    refreshBtn.setAttribute("title", "Refresh Sharp signals");
    if (typeof state.onRefresh === "function") {
      refreshBtn.addEventListener("click", state.onRefresh);
    }
    const collapseBtn = el(doc, "button", "sharp-icon-btn", "—");
    collapseBtn.setAttribute("type", "button");
    collapseBtn.setAttribute("title", "Collapse badge");
    if (typeof state.onToggle === "function") {
      collapseBtn.addEventListener("click", state.onToggle);
    }
    actions.appendChild(refreshBtn);
    actions.appendChild(collapseBtn);
    header.appendChild(actions);
    card.appendChild(header);

    const body = el(doc, "div", "sharp-body");

    if (activeDispute && disputeStatus) {
      const alertBox = el(doc, "div", "sharp-uma-alert sharp-uma-" + disputeStatus);
      alertBox.setAttribute("role", "status");

      const umaHead = el(doc, "div", "sharp-uma-head");
      const statusText = disputeStatus === "disputed"
        ? "DISPUTED · UMA ORACLEWATCH"
        : "PROPOSED · 2H CHALLENGE WINDOW";
      umaHead.appendChild(el(doc, "span", "sharp-uma-badge", statusText));
      umaHead.appendChild(el(doc, "span", "sharp-uma-score", "TENSION " + disputeTension + "/100"));
      alertBox.appendChild(umaHead);

      const spreadVal = Number(activeDispute.challengeSpreadPct);
      const metaParts = [
        formatDisputeCounts(activeDispute),
        "Vol " + formatUsd(getDisputeVolumeUsd(activeDispute))
      ];
      if (Number.isFinite(spreadVal)) {
        metaParts.push("Spread " + spreadVal.toFixed(1) + "%");
      }
      alertBox.appendChild(el(doc, "div", "sharp-uma-meta", metaParts.join(" · ")));

      const umaLink = el(doc, "a", "sharp-uma-link", "Open OracleWatch Live Pro Alerts →");
      umaLink.setAttribute("href", ORACLEWATCH_URL);
      umaLink.setAttribute("target", "_blank");
      umaLink.setAttribute("rel", "noopener noreferrer");
      alertBox.appendChild(umaLink);

      body.appendChild(alertBox);
    }

    if (state.loading && !sig) {
      body.appendChild(el(doc, "div", "sharp-note", "Loading live Sharp whale & cluster radar..."));
    } else if (state.error && !sig) {
      body.appendChild(el(doc, "div", "sharp-note", "Feed unavailable: " + state.error));
    } else if (!sig) {
      body.appendChild(el(doc, "div", "sharp-note", "No active whale clusters right now."));
    } else {
      const labelText = match.matched
        ? "THIS MARKET · LIVE WHALE SIGNAL"
        : (state.context && state.context.isMarketPage
            ? "NO CLUSTER ON THIS MARKET · TOP LIVE SIGNAL"
            : "TOP LIVE POLYMARKET WHALE SIGNAL");
      body.appendChild(el(doc, "div", match.matched ? "sharp-match-label direct" : "sharp-match-label", labelText));

      const question = String(sig.question || (sig.market && sig.market.question) || sig.slug || "Polymarket Signal");
      body.appendChild(el(doc, "p", "sharp-question", question));

      // Score meter
      const scoreRow = el(doc, "div", "sharp-score-row");
      const scoreWrap = el(doc, "div");
      scoreWrap.appendChild(el(doc, "span", "sharp-score-num", String(score)));
      scoreWrap.appendChild(el(doc, "span", "sharp-score-denom", "/100"));
      scoreRow.appendChild(scoreWrap);

      const track = el(doc, "div", "sharp-bar-track");
      const fill = el(doc, "div", "sharp-bar-fill");
      fill.style.width = score + "%";
      track.appendChild(fill);
      scoreRow.appendChild(track);
      body.appendChild(scoreRow);

      // 4-cell metrics grid
      const grid = el(doc, "div", "sharp-grid");

      const sideCell = el(doc, "div", "sharp-metric");
      sideCell.appendChild(el(doc, "div", "sharp-metric-label", "Side & Outcome"));
      const sideVal = el(
        doc,
        "div",
        "sharp-metric-val " + (side === "BUY" ? "sharp-side-buy" : "sharp-side-sell"),
        side + (sig.outcome ? " · " + String(sig.outcome) : "")
      );
      sideCell.appendChild(sideVal);
      grid.appendChild(sideCell);

      const notionalCell = el(doc, "div", "sharp-metric");
      notionalCell.appendChild(el(doc, "div", "sharp-metric-label", "Notional"));
      notionalCell.appendChild(el(doc, "div", "sharp-metric-val", formatUsd(sig.notionalUsd)));
      grid.appendChild(notionalCell);

      const walletsCell = el(doc, "div", "sharp-metric");
      walletsCell.appendChild(el(doc, "div", "sharp-metric-label", "Wallets Converged"));
      const wCount = Math.max(1, Number(sig.walletCount) || 1);
      walletsCell.appendChild(
        el(doc, "div", "sharp-metric-val", wCount + (wCount === 1 ? " wallet" : " wallets"))
      );
      grid.appendChild(walletsCell);

      const priceCell = el(doc, "div", "sharp-metric");
      priceCell.appendChild(el(doc, "div", "sharp-metric-label", "Signal Price"));
      const priceNum = Number(sig.price);
      const priceStr = Number.isFinite(priceNum) ? (priceNum * 100).toFixed(1) + "¢" : "—";
      priceCell.appendChild(el(doc, "div", "sharp-metric-val", priceStr));
      grid.appendChild(priceCell);

      body.appendChild(grid);

      // Flags
      const flags = Array.isArray(sig.flags) ? sig.flags.slice(0, 4) : [];
      if (flags.length) {
        const flagsWrap = el(doc, "div", "sharp-flags");
        flags.forEach((f) => {
          flagsWrap.appendChild(el(doc, "span", "sharp-flag", formatFlagLabel(f)));
        });
        body.appendChild(flagsWrap);
      }
    }

    if (state.proError) {
      body.appendChild(el(doc, "div", "sharp-note", state.proError));
    }

    const actionsRow = el(doc, "div", "sharp-actions-row");
    const qtBtn = el(doc, "a", "sharp-action-btn sharp-action-qt sharp-action-span", "⚡ Quick Trade (CLOB V2 · 15/5 bps)");
    qtBtn.setAttribute("href", buildQuickTradeUrl(state.context, state.match));
    qtBtn.setAttribute("target", "_blank");
    qtBtn.setAttribute("rel", "noopener noreferrer");
    actionsRow.appendChild(qtBtn);

    const copyBtn = el(doc, "a", "sharp-action-btn sharp-action-copy", "🐋 Copy Whales");
    copyBtn.setAttribute("href", COPY_WHALES_URL);
    copyBtn.setAttribute("target", "_blank");
    copyBtn.setAttribute("rel", "noopener noreferrer");
    actionsRow.appendChild(copyBtn);

    const perpsBtn = el(doc, "a", "sharp-action-btn sharp-action-perps", "📈 Perps (89)");
    perpsBtn.setAttribute("href", PERPS_URL);
    perpsBtn.setAttribute("target", "_blank");
    perpsBtn.setAttribute("rel", "noopener noreferrer");
    actionsRow.appendChild(perpsBtn);
    body.appendChild(actionsRow);

    const cta = el(
      doc,
      "a",
      "sharp-cta",
      state.tier === "pro"
        ? "Open Sharp Pro Terminal →"
        : "Unlock Full Wallets & 50 Signals ($5/7d USDC) →"
    );
    cta.setAttribute("href", SHARP_URL);
    cta.setAttribute("target", "_blank");
    cta.setAttribute("rel", "noopener noreferrer");
    body.appendChild(cta);

    card.appendChild(body);
    root.appendChild(card);
    return root;
  }

  function sendRuntimeMessage(ext, msg) {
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
        resolve({ ok: false, error: (err && err.message) || "Runtime message failed" });
      }
    });
  }

  function bootstrapBrowserOverlay() {
    if (typeof document === "undefined" || !document.body) return;
    if (document.getElementById(OVERLAY_ID)) return;

    const ext = globalScope.browser || globalScope.chrome || null;
    const root = document.createElement("div");
    root.id = OVERLAY_ID;
    document.body.appendChild(root);

    const state = {
      collapsed: false,
      loading: true,
      tier: "free",
      proError: null,
      error: null,
      signals: [],
      disputes: [],
      context: extractMarketContext(globalScope.location, document),
      match: { matched: false, signal: null },
      disputeMatch: { matched: false, dispute: null, matches: [] },
      onToggle: () => {
        state.collapsed = !state.collapsed;
        renderOverlayContent(document, root, state);
      },
      onRefresh: () => loadSignals(true)
    };

    function recomputeAndRender() {
      state.context = extractMarketContext(globalScope.location, document);
      state.match = matchSignalsToMarket(state.signals, state.context);
      state.disputeMatch = matchDisputeToMarket(state.disputes, state.context);
      renderOverlayContent(document, root, state);
    }

    async function loadSignals(forceRefresh) {
      state.loading = true;
      renderOverlayContent(document, root, state);
      const refreshFlag = Boolean(forceRefresh);
      const [sigRes, dispRes] = await Promise.all([
        sendRuntimeMessage(ext, { type: "SHARP_GET_SIGNALS", forceRefresh: refreshFlag }),
        sendRuntimeMessage(ext, { type: "SHARP_GET_DISPUTES", forceRefresh: refreshFlag })
      ]);
      state.loading = false;
      if (sigRes && sigRes.ok) {
        state.signals = Array.isArray(sigRes.signals) ? sigRes.signals : [];
        state.tier = sigRes.tier || "free";
        state.proError = sigRes.proError || null;
        state.error = null;
      } else {
        state.error = (sigRes && sigRes.error) || "Unable to fetch Sharp feed";
      }
      if (dispRes && dispRes.ok) {
        state.disputes = Array.isArray(dispRes.opportunities) ? dispRes.opportunities : [];
      }
      recomputeAndRender();
    }

    renderOverlayContent(document, root, state);
    loadSignals(false);

    // Watch Polymarket SPA route transitions cleanly
    let lastHref = String(globalScope.location && globalScope.location.href || "");
    let lastTitle = String(document.title || "");
    globalScope.setInterval(() => {
      const href = String(globalScope.location && globalScope.location.href || "");
      const title = String(document.title || "");
      if (href !== lastHref || title !== lastTitle) {
        lastHref = href;
        lastTitle = title;
        recomputeAndRender();
      }
    }, 1200);
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      SHARP_URL,
      ORACLEWATCH_URL,
      COPY_WHALES_URL,
      PERPS_URL,
      buildQuickTradeUrl,
      normalizeSlug,
      tokenize,
      extractMarketContext,
      scoreSignalMatch,
      matchSignalsToMarket,
      getDisputeStatus,
      getDisputeTensionScore,
      getDisputeVolumeUsd,
      getDisputeCounts,
      formatDisputeCounts,
      matchDisputeToMarket,
      formatUsd,
      formatFlagLabel,
      renderOverlayContent
    };
  } else if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootstrapBrowserOverlay, { once: true });
    } else {
      bootstrapBrowserOverlay();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
