import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contentApi = require(join(root, "content.js"));
const bgApi = require(join(root, "background.js"));
const popupApi = require(join(root, "popup.js"));

// Minimal safe mock DOM for testing renderOverlayContent without external libs
function createMockDocument() {
  function makeNode(tag) {
    const node = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      style: {},
      attributes: {},
      children: [],
      listeners: {},
      get firstChild() {
        return this.children[0] || null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        return child;
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k];
      },
      addEventListener(ev, fn) {
        this.listeners[ev] = fn;
      }
    };
    return node;
  }
  return { createElement: makeNode };
}

function collectText(node, out = []) {
  if (node.textContent) out.push(node.textContent);
  for (const child of node.children || []) collectText(child, out);
  return out;
}

function collectNodes(node, out = []) {
  out.push(node);
  for (const child of node.children || []) collectNodes(child, out);
  return out;
}

// 1. Manifest schema & PNG icon integrity
test("manifest.json is valid MV3 for Firefox AMO & Chrome with minimal permissions and valid PNG icons", async () => {
  const raw = await readFile(join(root, "manifest.json"), "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "1.3.0");
  assert.equal(manifest.browser_specific_settings?.gecko?.id, "sharp-overlay@monis.dpdns.org");
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "109.0");
  assert.deepEqual(manifest.browser_specific_settings?.gecko?.data_collection_permissions, {
    required: ["none"]
  });
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://sharp.monis.dpdns.org/*"]);
  assert.equal(manifest.background?.service_worker, "background.js");
  assert.deepEqual(manifest.background?.scripts, ["background.js"]);
  assert.equal(manifest.action?.default_popup, "popup.html");
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ["https://polymarket.com/*"]);
  assert.deepEqual(manifest.content_scripts[0].js, ["content.js"]);
  assert.deepEqual(manifest.content_scripts[0].css, ["overlay.css"]);

  const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const size of [16, 48, 128]) {
    const iconRel = manifest.icons[String(size)];
    assert.equal(iconRel, `icons/icon-${size}.png`);
    const buf = await readFile(join(root, iconRel));
    assert.ok(buf.subarray(0, 8).equals(pngMagic), `${iconRel} must have valid PNG magic header`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.equal(width, size, `${iconRel} width must be ${size}`);
    assert.equal(height, size, `${iconRel} height must be ${size}`);
  }
});

// 2. Market slug & title matching logic
test("matchSignalsToMarket matches by exact slug, partial slug, title token overlap, and falls back cleanly", () => {
  const fixtures = [
    {
      id: "sig-1",
      slug: "dota2-liquid-1win-2026-12-13",
      question: "Dota 2: Team Liquid vs 1win (BO3) - DreamLeague Playoffs",
      outcome: "Team Liquid",
      side: "BUY",
      price: 0.945,
      notionalUsd: 7058.65,
      walletCount: 5,
      sharpScore: 69,
      flags: ["WALLET_CLUSTER", "CONVICTION_WHALE"]
    },
    {
      id: "sig-2",
      slug: "fed-rate-cut-december-2026",
      question: "Will the Federal Reserve cut interest rates in December 2026?",
      outcome: "Yes",
      side: "BUY",
      price: 0.62,
      notionalUsd: 24500,
      walletCount: 3,
      sharpScore: 84,
      flags: ["WALLET_CLUSTER", "WHALE_TRADE"]
    }
  ];

  // Exact slug match
  const exact = contentApi.matchSignalsToMarket(fixtures, {
    isMarketPage: true,
    slug: "dota2-liquid-1win-2026-12-13",
    title: "Dota 2: Team Liquid vs 1win"
  });
  assert.equal(exact.matched, true);
  assert.equal(exact.matchScore, 1.0);
  assert.equal(exact.signal.id, "sig-1");

  // Title token overlap match (different URL slug formatting)
  const tokenMatch = contentApi.matchSignalsToMarket(fixtures, {
    isMarketPage: true,
    slug: "federal-reserve-interest-rates-december",
    title: "Federal Reserve cut interest rates December 2026"
  });
  assert.equal(tokenMatch.matched, true);
  assert.ok(tokenMatch.matchScore >= 0.5);
  assert.equal(tokenMatch.signal.id, "sig-2");

  // Unmatched market page falls back to top sharpScore signal
  const fallback = contentApi.matchSignalsToMarket(fixtures, {
    isMarketPage: true,
    slug: "completely-unrelated-oscar-nominee",
    title: "Who will win Best Picture at the Oscars?"
  });
  assert.equal(fallback.matched, false);
  assert.equal(fallback.signal.id, "sig-2");

  // Empty signals array handled safely
  const empty = contentApi.matchSignalsToMarket([], { isMarketPage: true, slug: "test" });
  assert.equal(empty.matched, false);
  assert.equal(empty.signal, null);
});

// 3. Zero-XSS static audit + mock DOM rendering test
test("all extension scripts forbid innerHTML/eval and render untrusted strings safely via textContent", async () => {
  const jsFiles = ["background.js", "content.js", "popup.js"];
  const forbidden = [
    /\binnerHTML\b/,
    /\bouterHTML\b/,
    /\binsertAdjacentHTML\b/,
    /\bdocument\.write\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/
  ];
  for (const file of jsFiles) {
    const src = await readFile(join(root, file), "utf8");
    for (const re of forbidden) {
      assert.ok(!re.test(src), `${file} must not match forbidden XSS pattern ${re}`);
    }
  }

  // Ensure popup.html has no inline event handlers or remote scripts/stylesheets (MV3 CSP & AMO compliance)
  const popupHtml = await readFile(join(root, "popup.html"), "utf8");
  assert.ok(!/\son[a-z]+\s*=/i.test(popupHtml), "popup.html must not contain inline event handlers");
  assert.ok(!/<script[^>]+src=["']https?:/i.test(popupHtml), "popup.html must not load remote scripts");
  assert.ok(!/<link[^>]+href=["']https?:/i.test(popupHtml), "popup.html must not load remote stylesheets");

  const doc = createMockDocument();
  const rootEl = doc.createElement("div");
  const xssPayload = '<img src=x onerror="alert(1)">';
  const rendered = contentApi.renderOverlayContent(doc, rootEl, {
    collapsed: false,
    loading: false,
    tier: "free",
    context: { isMarketPage: true, slug: "test-xss" },
    match: {
      matched: true,
      signal: {
        question: xssPayload,
        outcome: "<script>evil()</script>",
        side: "BUY",
        price: 0.75,
        notionalUsd: 12500,
        walletCount: 4,
        sharpScore: 78,
        flags: ["WALLET_CLUSTER", "<b>BAD</b>"]
      }
    },
    disputeMatch: {
      matched: true,
      dispute: {
        slug: "test-xss",
        question: xssPayload,
        status: "disputed",
        disputeScore: 85,
        disputeRounds: 4,
        proposalCount: 5,
        volumeUsd: 1250000,
        challengeSpreadPct: 3.2
      }
    }
  });

  const allNodes = collectNodes(rendered);
  // Verify no injected IMG or SCRIPT tags exist in DOM tree
  assert.equal(allNodes.some((n) => n.tagName === "IMG" || n.tagName === "SCRIPT"), false);
  const texts = collectText(rendered);
  assert.ok(texts.includes(xssPayload), "question must be preserved verbatim as inert textContent");
  assert.ok(texts.includes("BUY · <script>evil()</script>"));
  const cta = allNodes.find((n) => n.tagName === "A" && n.className === "sharp-cta");
  assert.ok(cta, "must render Sharp Pro CTA link");
  assert.equal(cta.getAttribute("href"), "https://sharp.monis.dpdns.org");
  const umaLink = allNodes.find((n) => n.tagName === "A" && n.className === "sharp-uma-link");
  assert.ok(umaLink, "must render OracleWatch UMA CTA link");
  assert.equal(umaLink.getAttribute("href"), "https://sharp.monis.dpdns.org/#oraclewatch");
});

// 3b. OracleWatch UMA dispute matching, overlay badge rendering, and popup rendering
test("matchDisputeToMarket & OracleWatch UMA badge render DISPUTED and PROPOSED 2h windows cleanly", () => {
  const disputes = [
    {
      id: "1144471",
      slug: "will-satoshi-move-any-bitcoin-in-2026",
      question: "Will Satoshi move any Bitcoin in 2026?",
      status: "disputed",
      disputeRounds: 15,
      proposalCount: 15,
      disputeScore: 85,
      volumeUsd: 21996004.81,
      challengeSpreadPct: 1.6
    },
    {
      id: "2200001",
      slug: "us-cpi-above-3-percent-december-2026",
      question: "Will US CPI print above 3.0% for December 2026?",
      status: "proposed",
      disputeRounds: 0,
      proposalCount: 1,
      tensionScore: 71,
      volumeUsd: 845000,
      challengeSpreadPct: 8.4
    },
    {
      id: "9999999",
      slug: "already-resolved-market",
      question: "Already resolved market?",
      status: "resolved",
      disputeScore: 90,
      volumeUsd: 500000
    }
  ];

  // Exact slug match on DISPUTED market
  const dispMatch = contentApi.matchDisputeToMarket(disputes, {
    isMarketPage: true,
    slug: "will-satoshi-move-any-bitcoin-in-2026",
    title: "Will Satoshi move any Bitcoin in 2026?"
  });
  assert.equal(dispMatch.matched, true);
  assert.equal(dispMatch.matchScore, 1.0);
  assert.equal(dispMatch.dispute.id, "1144471");

  // Title overlap match on PROPOSED (2h challenge window) market
  const propMatch = contentApi.matchDisputeToMarket(disputes, {
    isMarketPage: true,
    slug: "cpi-december-2026-release",
    title: "Will US CPI print above 3.0% for December 2026?"
  });
  assert.equal(propMatch.matched, true);
  assert.equal(propMatch.dispute.id, "2200001");

  // Resolved market is ignored
  const resolvedMatch = contentApi.matchDisputeToMarket(disputes, {
    isMarketPage: true,
    slug: "already-resolved-market",
    title: "Already resolved market?"
  });
  assert.equal(resolvedMatch.matched, false);
  assert.equal(resolvedMatch.dispute, null);

  // Render expanded DISPUTED badge
  const doc = createMockDocument();
  const rootExpanded = doc.createElement("div");
  contentApi.renderOverlayContent(doc, rootExpanded, {
    collapsed: false,
    loading: false,
    tier: "free",
    context: { isMarketPage: true, slug: "will-satoshi-move-any-bitcoin-in-2026" },
    match: { matched: false, signal: null },
    disputeMatch: dispMatch
  });
  const expTexts = collectText(rootExpanded);
  assert.ok(expTexts.includes("DISPUTED · UMA ORACLEWATCH"));
  assert.ok(expTexts.includes("TENSION 85/100"));
  assert.ok(expTexts.some((t) => t.includes("15 disputes · 15 proposals") && t.includes("$22.00M")));

  // Render collapsed pill with active UMA alert
  const rootCollapsed = doc.createElement("div");
  contentApi.renderOverlayContent(doc, rootCollapsed, {
    collapsed: true,
    loading: false,
    tier: "free",
    context: { isMarketPage: true, slug: "will-satoshi-move-any-bitcoin-in-2026" },
    match: { matched: false, signal: null },
    disputeMatch: dispMatch
  });
  const colTexts = collectText(rootCollapsed);
  assert.ok(colTexts.includes("UMA DISPUTED 85/100"));

  // Render expanded PROPOSED 2h window badge
  const rootProposed = doc.createElement("div");
  contentApi.renderOverlayContent(doc, rootProposed, {
    collapsed: false,
    loading: false,
    tier: "free",
    context: { isMarketPage: true, slug: "us-cpi-above-3-percent-december-2026" },
    match: { matched: false, signal: null },
    disputeMatch: propMatch
  });
  const propTexts = collectText(rootProposed);
  assert.ok(propTexts.includes("PROPOSED · 2H CHALLENGE WINDOW"));
  assert.ok(propTexts.includes("TENSION 71/100"));
  assert.ok(propTexts.some((t) => t.includes("0 disputes · 1 proposal") && t.includes("$845.0K")));

  // Render popup OracleWatch tab items safely with XSS payloads
  const popupList = doc.createElement("div");
  popupApi.renderDisputes(
    popupList,
    [
      disputes[0],
      Object.assign({}, disputes[1], {
        slug: "javascript:alert(1)//us-cpi",
        question: '<svg onload="alert(1)">CPI Test'
      })
    ],
    doc
  );
  const popupNodes = collectNodes(popupList);
  assert.equal(popupNodes.some((n) => n.tagName === "SVG" || n.tagName === "SCRIPT"), false);
  const popupLinks = popupNodes.filter((n) => n.tagName === "A");
  assert.equal(popupLinks.length, 2);
  assert.ok(popupLinks[0].getAttribute("href").startsWith("https://polymarket.com/event/"));
  assert.ok(popupLinks[1].getAttribute("href").startsWith("https://polymarket.com/event/"));
  const popupTexts = collectText(popupList);
  assert.ok(popupTexts.includes("DISPUTED"));
  assert.ok(popupTexts.includes("PROPOSED · 2H"));
  assert.ok(popupTexts.includes("TENSION 85/100"));
  assert.ok(popupTexts.includes("TENSION 71/100"));
  assert.ok(popupTexts.includes('<svg onload="alert(1)">CPI Test'));
});

// 4. Background 30s cache & stale-on-502 resilience unit test
test("background caches signals 30s and preserves stale cache if upstream blips 502", async () => {
  bgApi.clearCache();
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          ok: true,
          tier: "free",
          signals: [{ id: "live-1", slug: "btc-100k", question: "Will BTC hit 100k?", sharpScore: 72, side: "BUY", notionalUsd: 9500, walletCount: 3, flags: ["WALLET_CLUSTER"] }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ ok: false, error: { code: "upstream_unavailable", message: "Upstream 429" } }),
      { status: 502, headers: { "content-type": "application/json" } }
    );
  };

  const first = await bgApi.fetchSignalsFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.equal(calls, 1);

  // Second call within 30s hits memory cache without another network request
  const cached = await bgApi.fetchSignalsFromSharp({ forceRefresh: false, fetchImpl: mockFetch });
  assert.equal(cached.ok, true);
  assert.equal(cached.cached, true);
  assert.equal(calls, 1);

  // Forced refresh hitting 502 gracefully falls back to stale cache instead of failing UI
  const stale = await bgApi.fetchSignalsFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(stale.ok, true);
  assert.equal(stale.stale, true);
  assert.equal(stale.signals[0].id, "live-1");
});

// 4b. Background 60s OracleWatch /api/disputes cache & stale-on-502 resilience unit test
test("background caches /api/disputes for 60s and preserves stale cache if upstream blips 502", async () => {
  assert.equal(bgApi.DISPUTES_URL, "https://sharp.monis.dpdns.org/api/disputes");
  assert.equal(bgApi.DISPUTES_CACHE_TTL_MS, 60000);
  bgApi.clearCache();
  let calls = 0;
  const mockFetch = async (url) => {
    assert.equal(url, "https://sharp.monis.dpdns.org/api/disputes");
    calls++;
    if (calls === 1) {
      return new Response(
        JSON.stringify({
          ok: true,
          tier: "free",
          summary: { disputedCount: 49, proposedCount: 50, totalVolumeUsd: 44549859, available: 99 },
          count: 1,
          opportunities: [
            {
              id: "1144471",
              slug: "will-satoshi-move-any-bitcoin-in-2026",
              question: "Will Satoshi move any Bitcoin in 2026?",
              status: "disputed",
              disputeRounds: 15,
              proposalCount: 15,
              disputeScore: 85,
              volumeUsd: 21996004.81
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ ok: false, error: { message: "OracleWatch upstream 502" } }),
      { status: 502, headers: { "content-type": "application/json" } }
    );
  };

  const first = await bgApi.fetchDisputesFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.equal(first.opportunities.length, 1);
  assert.equal(first.summary.disputedCount, 49);
  assert.equal(calls, 1);

  const second = await bgApi.fetchDisputesFromSharp({ forceRefresh: false, fetchImpl: mockFetch });
  assert.equal(second.ok, true);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);

  const stale = await bgApi.fetchDisputesFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(stale.ok, true);
  assert.equal(stale.cached, true);
  assert.equal(stale.stale, true);
  assert.equal(stale.opportunities[0].id, "1144471");
});

// 5. Live fetch against https://sharp.monis.dpdns.org/api/signals
test("live fetch against https://sharp.monis.dpdns.org/api/signals succeeds and matches live market", async () => {
  bgApi.clearCache();
  let res = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    res = await bgApi.fetchSignalsFromSharp({ forceRefresh: true });
    if (res.ok) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assert.equal(res.ok, true, `Sharp API fetch failed after retries: ${res.error || "unknown"}`);
  assert.equal(res.cached, false);
  assert.ok(Array.isArray(res.signals) && res.signals.length > 0, "live Sharp feed must return >=1 signal");

  const top = res.signals[0];
  assert.ok(typeof top.sharpScore === "number" && top.sharpScore >= 0 && top.sharpScore <= 100);
  assert.ok(typeof top.side === "string" && top.side.length > 0);
  assert.ok(typeof top.notionalUsd === "number" && top.notionalUsd > 0);
  assert.ok(Array.isArray(top.flags));

  // Immediate second call should hit 30s memory cache
  const res2 = await bgApi.fetchSignalsFromSharp({ forceRefresh: false });
  assert.equal(res2.ok, true);
  assert.equal(res2.cached, true);

  // Matching against live top signal slug should return direct match
  const liveSlug = top.slug || top.market?.slug || "";
  const liveQuestion = top.question || top.market?.question || "";
  const match = contentApi.matchSignalsToMarket(res.signals, {
    isMarketPage: true,
    slug: liveSlug,
    title: liveQuestion
  });
  assert.equal(match.matched, true);
  assert.equal(match.signal.id, top.id);
});

// 5b. Live fetch against https://sharp.monis.dpdns.org/api/disputes
test("live fetch against https://sharp.monis.dpdns.org/api/disputes matches OracleWatch schema and slug matching", async () => {
  bgApi.clearCache();
  let res = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await bgApi.fetchDisputesFromSharp({ forceRefresh: true });
    if (res.ok) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assert.equal(res.ok, true, `Sharp /api/disputes fetch failed after retries: ${res.error || "unknown"}`);
  assert.equal(res.cached, false);
  assert.ok(Array.isArray(res.opportunities) && res.opportunities.length > 0, "live OracleWatch feed must return >=1 opportunity");

  const top = res.opportunities[0];
  const status = contentApi.getDisputeStatus(top);
  assert.ok(status === "disputed" || status === "proposed", `unexpected status: ${top.status}`);
  const tension = contentApi.getDisputeTensionScore(top);
  assert.ok(tension >= 0 && tension <= 100);
  assert.ok(typeof top.slug === "string" && top.slug.length > 0);
  assert.ok(typeof top.question === "string" && top.question.length > 0);
  assert.ok(contentApi.getDisputeVolumeUsd(top) >= 0);

  // Immediate second call should hit 60s memory cache
  const res2 = await bgApi.fetchDisputesFromSharp({ forceRefresh: false });
  assert.equal(res2.ok, true);
  assert.equal(res2.cached, true);

  // Matching against live top dispute slug should return direct match
  const match = contentApi.matchDisputeToMarket(res.opportunities, {
    isMarketPage: true,
    slug: top.slug,
    title: top.question
  });
  assert.equal(match.matched, true);
  assert.equal(match.dispute.slug, top.slug);
});

// Helper to parse ZIP Central Directory + extract entry bytes
function readZipEntries(zipBuf) {
  assert.ok(zipBuf.length > 1000, "zip must be non-empty");
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, "must begin with ZIP local file header");
  const entries = new Map();
  let pos = 0;
  while (pos < zipBuf.length - 4) {
    if (zipBuf.readUInt32LE(pos) === 0x02014b50) {
      const method = zipBuf.readUInt16LE(pos + 10);
      const compSize = zipBuf.readUInt32LE(pos + 20);
      const nameLen = zipBuf.readUInt16LE(pos + 28);
      const extraLen = zipBuf.readUInt16LE(pos + 30);
      const commentLen = zipBuf.readUInt16LE(pos + 32);
      const localOffset = zipBuf.readUInt32LE(pos + 42);
      const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
      const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
      const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const rawData = zipBuf.subarray(dataStart, dataStart + compSize);
      const content = method === 8 ? inflateRawSync(rawData) : rawData;
      entries.set(name, content);
      pos += 46 + nameLen + extraLen + commentLen;
    } else {
      pos++;
    }
  }
  return entries;
}

// 6. Packaged Firefox AMO & Chrome MV3 .zip archive validation
test("dist Firefox AMO & Chrome MV3 zips exist, are valid ZIPs, contain only runtime files, and have valid v1.3.0 manifests", async () => {
  const expected = [
    "manifest.json",
    "background.js",
    "content.js",
    "overlay.css",
    "popup.html",
    "popup.js",
    "icons/icon-16.png",
    "icons/icon-48.png",
    "icons/icon-128.png"
  ];

  const ffEntries = readZipEntries(await readFile(join(root, "dist/sharp-polymarket-overlay-firefox.zip")));
  assert.deepEqual(Array.from(ffEntries.keys()), expected);
  const ffManifest = JSON.parse(ffEntries.get("manifest.json").toString("utf8"));
  assert.equal(ffManifest.version, "1.3.0");
  assert.equal(ffManifest.browser_specific_settings?.gecko?.strict_min_version, "109.0");
  assert.deepEqual(ffManifest.browser_specific_settings?.gecko?.data_collection_permissions, { required: ["none"] });
  assert.deepEqual(ffManifest.background?.scripts, ["background.js"]);

  const chromeEntries = readZipEntries(await readFile(join(root, "dist/sharp-polymarket-overlay-chrome.zip")));
  assert.deepEqual(Array.from(chromeEntries.keys()), expected);
  const chromeManifest = JSON.parse(chromeEntries.get("manifest.json").toString("utf8"));
  assert.equal(chromeManifest.version, "1.3.0");
  assert.equal(chromeManifest.background?.service_worker, "background.js");
  assert.equal(chromeManifest.background?.scripts, undefined);
  assert.equal(chromeManifest.browser_specific_settings, undefined);
});

// 7. v1.3.0 Quick Trade (CLOB V2 · 15/5 bps), Copy Whales, & Perps (89) overlay + popup actions
test("v1.3.0 renders Quick Trade (15/5 bps) with ?slug= prefill, Copy Whales, and Perps (89) links safely", async () => {
  assert.equal(
    contentApi.buildQuickTradeUrl({ isMarketPage: true, slug: "fed-rate-cut-december-2026" }, null),
    "https://sharp.monis.dpdns.org/?slug=fed-rate-cut-december-2026"
  );
  assert.equal(
    contentApi.buildQuickTradeUrl({ isMarketPage: false, slug: "" }, { signal: { slug: "btc-150k" } }),
    "https://sharp.monis.dpdns.org/?slug=btc-150k"
  );
  assert.equal(
    contentApi.buildQuickTradeUrl({ isMarketPage: false, slug: "" }, null),
    "https://sharp.monis.dpdns.org/"
  );

  const doc = createMockDocument();
  const rootEl = doc.createElement("div");
  contentApi.renderOverlayContent(doc, rootEl, {
    collapsed: false,
    loading: false,
    tier: "free",
    signals: [],
    disputes: [],
    context: { isMarketPage: true, slug: "us-election-winner", title: "US Election Winner" },
    match: { matched: false, signal: null },
    disputeMatch: { matched: false, dispute: null, matches: [] }
  });
  const links = collectNodes(rootEl).filter((n) => n.tagName === "A");
  const qtLink = links.find((a) => a.textContent.includes("Quick Trade") && a.textContent.includes("15/5 bps"));
  const copyLink = links.find((a) => a.textContent.includes("Copy Whales"));
  const perpsLink = links.find((a) => a.textContent.includes("Perps (89)"));
  assert.ok(qtLink, "overlay must render Quick Trade (15/5 bps) link");
  assert.equal(qtLink.getAttribute("href"), "https://sharp.monis.dpdns.org/?slug=us-election-winner");
  assert.ok(copyLink, "overlay must render Copy Whales link");
  assert.equal(copyLink.getAttribute("href"), "https://sharp.monis.dpdns.org/copy-whales");
  assert.ok(perpsLink, "overlay must render Perps (89) link");
  assert.equal(perpsLink.getAttribute("href"), "https://sharp.monis.dpdns.org/perps");

  const popupHtml = await readFile(join(root, "popup.html"), "utf8");
  assert.match(popupHtml, /Quick Trade \(CLOB V2 · 15\/5 bps\)/);
  assert.match(popupHtml, /Copy Whales/);
  assert.match(popupHtml, /https:\/\/sharp\.monis\.dpdns\.org\/copy-whales/);
  assert.match(popupHtml, /Perps \(89\)/);
  assert.match(popupHtml, /https:\/\/sharp\.monis\.dpdns\.org\/perps/);
  assert.match(popupHtml, /https:\/\/sharp\.monis\.dpdns\.org\/\?tab=perps/);
});

// 8. v1.3.0 Perps (89) background cache, pure-DOM popup rendering, XSS safety, and live API schema
test("v1.3.0 Perps (89) fetcher caches cleanly, renders pure DOM cards with APR/OI/links, and matches live /api/perps", async () => {
  assert.equal(bgApi.PERPS_URL, "https://sharp.monis.dpdns.org/api/perps?limit=12&sort=apr");
  assert.equal(popupApi.safePerpUrl("H100-USD"), "https://sharp.monis.dpdns.org/perps/H100-USD");
  assert.equal(popupApi.safePerpUrl("openai-usd"), "https://sharp.monis.dpdns.org/perps/OPENAI-USD");
  assert.equal(popupApi.safePerpUrl("<script>alert(1)</script>"), "https://sharp.monis.dpdns.org/perps/SCRIPTALERT1SCRIPT");
  assert.equal(popupApi.safePerpUrl(""), "https://sharp.monis.dpdns.org/perps");

  // Pure DOM popup rendering test (zero innerHTML, XSS safe)
  const doc = createMockDocument();
  const container = doc.createElement("div");
  const fixtureMarkets = [
    {
      symbol: "H100-USD",
      category: "commodity",
      markPrice: 2.65,
      oiUsd: 45577.14,
      fundingAprPct: -601.78,
      maxLeverage: 3
    },
    {
      symbol: "OPENAI-USD",
      category: "pre_ipo",
      markPrice: 295.4,
      oiUsd: 1245000,
      fundingAprPct: 48.2,
      maxLeverage: 5
    },
    {
      symbol: "BTC-USD",
      category: "crypto",
      markPrice: 88500,
      oiUsd: 8524169.38,
      fundingAprPct: 67.35,
      maxLeverage: 20
    }
  ];
  popupApi.renderPerps(container, fixtureMarkets, doc);
  const nodes = collectNodes(container);
  assert.equal(nodes.some((n) => n.tagName === "SCRIPT" || n.tagName === "IMG"), false);
  const links = nodes.filter((n) => n.tagName === "A");
  assert.equal(links.length, 3);
  assert.equal(links[0].getAttribute("href"), "https://sharp.monis.dpdns.org/perps/H100-USD");
  assert.equal(links[1].getAttribute("href"), "https://sharp.monis.dpdns.org/perps/OPENAI-USD");
  assert.equal(links[2].getAttribute("href"), "https://sharp.monis.dpdns.org/perps/BTC-USD");
  const texts = collectText(container).join(" | ");
  assert.match(texts, /H100-USD/);
  assert.match(texts, /-601\.8% APR/);
  assert.match(texts, /OI \$45\.6K/);
  assert.match(texts, /OPENAI-USD/);
  assert.match(texts, /\+48\.2% APR/);
  assert.match(texts, /BTC-USD/);
  assert.match(texts, /OI \$8\.52M/);

  // Background cache + stale fallback test
  bgApi.clearCache();
  let calls = 0;
  const mockFetch = async (url) => {
    calls += 1;
    assert.equal(url, bgApi.PERPS_URL);
    if (calls === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          totalMarkets: 89,
          stats: { totalMarkets: 89, totalOiUsd: 35374889.98, topAbsAprSymbol: "H100-USD", topAbsAprPct: -601.78 },
          markets: fixtureMarkets
        })
      };
    }
    return { ok: false, status: 503, json: async () => ({ error: { message: "upstream down" } }) };
  };
  const first = await bgApi.fetchPerpsFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.equal(first.totalMarkets, 89);
  assert.equal(first.markets.length, 3);
  const second = await bgApi.fetchPerpsFromSharp({ forceRefresh: false, fetchImpl: mockFetch });
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  const staleFallback = await bgApi.fetchPerpsFromSharp({ forceRefresh: true, fetchImpl: mockFetch });
  assert.equal(staleFallback.ok, true);
  assert.equal(staleFallback.stale, true);
  assert.equal(staleFallback.totalMarkets, 89);

  // Live Sharp /api/perps endpoint compatibility check
  bgApi.clearCache();
  const live = await bgApi.fetchPerpsFromSharp({ forceRefresh: true, fetchImpl: globalThis.fetch });
  assert.equal(live.ok, true, `live /api/perps failed: ${live.error}`);
  assert.ok(live.totalMarkets >= 80, `expected >= 80 perps markets, got ${live.totalMarkets}`);
  assert.ok(Array.isArray(live.markets) && live.markets.length > 0 && live.markets.length <= 12);
  assert.ok(typeof live.markets[0].symbol === "string" && live.markets[0].symbol.length > 0);
});
