# Sharp — Polymarket Whale & Cluster Overlay

Live, zero-bloat Manifest V3 browser extension (dual-compatible **Firefox MV3** & **Chrome MV3**) that injects [Sharp](https://sharp.monis.dpdns.org) whale trade, multi-wallet cluster radar, and **Sharp v2.1 OracleWatch (UMA Optimistic Oracle Disputes & 2-Hour Challenge Windows)** directly onto `polymarket.com` market pages.

## Features
- **Polymarket Perps (89) Live Popup Tab (v1.3.0)**: Fetches live `/api/perps?limit=12&sort=apr` (60s cache) to display top Polymarket Perps (`H100-USD`, `OPENAI-USD`, `BTC-USD`, etc.) with Funding APR, OI, Mark Price, and 1-click links to `https://sharp.monis.dpdns.org/perps/<SYMBOL>` and `https://sharp.monis.dpdns.org/?tab=perps`.
- **1-Click Quick Trade (`15/5 bps`), Copy Whales & Perps (89)**: Both the floating `polymarket.com` overlay badge and toolbar popup include direct actions for Quick Trade (`?slug=` prefill, active `15/5 bps` builder code), Copy Whales (`/copy-whales`), and Perps (89) (`/perps`).
- **Live Market Matching**: Automatically detects the active Polymarket market slug and title on `polymarket.com/event/*` and `polymarket.com/market/*` (including Next.js SPA route transitions) and highlights matching whale/cluster activity.
- **OracleWatch UMA Dispute & 2-Hour Challenge Alerts (v1.1.0)**: Fetches live `/api/disputes` (60s cache) and renders a high-contrast **OracleWatch UMA Alert badge** inside the floating overlay whenever the current market is actively `DISPUTED` or in a `PROPOSED` 2-hour challenge window — showing tension score (`0–100`), dispute/proposal counts, volume, challenge spread, and a 1-click link to `https://sharp.monis.dpdns.org/#oraclewatch`.
- **Non-Intrusive Dark Floating Pill**: Collapsible bottom-right `#0B0D10` / `#A3E635` badge showing live Whale Score (`0–100`), Side & Outcome, Notional USD, Wallets Converged, Signal Price, Flags, and active UMA alert state even when collapsed.
- **Toolbar Popup (`Whales` | `OracleWatch UMA`)**: Tabbed popup giving instant access to Top 5 Polymarket Whale Signals and active UMA Disputes & 2-Hour Challenge Windows even when not on `polymarket.com`, plus local Sharp Pro API Key management (`storage.local` only).
- **Pro Tier Ready**: Enter a self-serve Sharp Pro key (`$5/7d` or `$15/mo` USDC from `https://sharp.monis.dpdns.org`) to unlock `/api/pro/signals` and full Pro `/api/disputes` feeds (up to 50 signals & disputes).
- **Privacy & Security**: Minimal permissions (`storage` + `https://sharp.monis.dpdns.org/*` only). Zero analytics, zero tracking, zero `innerHTML`/`eval`, zero remote scripts/CSS, zero runtime dependencies.

## Build, Pack & Test
```bash
# 1. Regenerate PNG icons (16/48/128)
node scripts/generate-icons.mjs

# 2. Package clean Firefox AMO & Chrome MV3 .zip archives
node scripts/pack.mjs

# 3. Run unit + live API + ZIP validation tests
NODE_USE_ENV_PROXY=1 NODE_OPTIONS="--no-network-family-autoselection --dns-result-order=ipv4first" node --test test/extension.test.mjs
```

## Upload to Firefox Add-ons (AMO) — $0 & Zero KYC
1. Create or sign in to a Mozilla account (email-only, **$0 fee, zero KYC**) at `https://addons.mozilla.org/developers/`.
2. Click **Submit a New Add-on** -> choose **On this site** (public listing on AMO).
3. Upload `dist/sharp-polymarket-overlay-firefox.zip`.
4. When asked *"Does your add-on require source code review?"*, select **No** (100% unminified, human-readable pure JS/CSS/HTML).
5. Fill in listing details:
   - **Add-on ID**: `sharp-overlay@monis.dpdns.org` (already embedded in `manifest.json`)
   - **Homepage / Support URL**: `https://sharp.monis.dpdns.org`
   - **Categories**: Shopping / Finance / Feeds, News & Blogging
   - **Data Collection**: None (`data_collection_permissions.required: ["none"]`)
6. Submit for automated AMO signing & review.

## Side-Load in Chrome / Brave / Edge (Unpacked MV3)
1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this directory (or distribute `dist/sharp-polymarket-overlay-chrome.zip` for Chrome Web Store).
4. Visit any market on `https://polymarket.com` to see the live Sharp floating badge & OracleWatch UMA alerts, or click the toolbar icon for `Whales` / `OracleWatch UMA` tabs and Pro Key settings.
