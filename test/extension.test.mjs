import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contentApi = require(join(root, "content.js"));
const bgApi = require(join(root, "background.js"));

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
  assert.equal(manifest.browser_specific_settings?.gecko?.id, "sharp-overlay@monis.dpdns.org");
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

// 6. Packaged Firefox AMO .zip archive validation
test("dist/sharp-polymarket-overlay-firefox.zip exists, is valid ZIP, and contains only runtime files", async () => {
  const zipBuf = await readFile(join(root, "dist/sharp-polymarket-overlay-firefox.zip"));
  assert.ok(zipBuf.length > 1000, "zip must be non-empty");
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, "must begin with ZIP local file header");

  // Parse filenames from Central Directory entries
  const names = [];
  let pos = 0;
  while (pos < zipBuf.length - 4) {
    if (zipBuf.readUInt32LE(pos) === 0x02014b50) {
      const nameLen = zipBuf.readUInt16LE(pos + 28);
      const extraLen = zipBuf.readUInt16LE(pos + 30);
      const commentLen = zipBuf.readUInt16LE(pos + 32);
      names.push(zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8"));
      pos += 46 + nameLen + extraLen + commentLen;
    } else {
      pos++;
    }
  }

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
  assert.deepEqual(names, expected);
});
