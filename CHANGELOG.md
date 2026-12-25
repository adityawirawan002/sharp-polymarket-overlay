# Changelog

## [1.2.0] - 2026-12-25
### Added
- **⚡ Quick Trade (CLOB V2)** & **🐋 Copy Whales** 1-click action buttons in both the Polymarket page overlay and extension popup.
- Market pages automatically pre-fill `https://sharp.monis.dpdns.org/?slug=<market-slug>` for 1-click non-custodial CLOB V2 trading via Sharp.
- Zero additional permissions requested (retains minimal `storage` + `https://sharp.monis.dpdns.org/*` only).

## [1.1.0] - 2026-12-15
### Added
- **Sharp v2.1 OracleWatch UMA Support**:
  - `background.js` now fetches and caches `https://sharp.monis.dpdns.org/api/disputes` (60s TTL, stale-on-error resilience, automatic Pro `Authorization: Bearer` header when a Sharp Pro key is saved).
  - `content.js` + `overlay.css` match active `DISPUTED` and `PROPOSED` (2-hour challenge window) markets on `polymarket.com/event/*` and `polymarket.com/market/*` and render a high-contrast **OracleWatch UMA Alert badge** displaying status, `tensionScore/100`, dispute/proposal count, volume, challenge spread, and a 1-click link to `https://sharp.monis.dpdns.org/#oraclewatch`.
  - Collapsed floating pill highlights active UMA dispute/proposal alerts immediately.
  - `popup.html` + `popup.js` add a clean `Whales` | `OracleWatch UMA` tab toggle with live market summary and active UMA dispute/2-hour window cards.
- **Dual Distribution Packaging**:
  - `scripts/pack.mjs` now outputs both `dist/sharp-polymarket-overlay-firefox.zip` (Firefox AMO MV3 with `gecko` settings) and `dist/sharp-polymarket-overlay-chrome.zip` (clean Chrome MV3 without Firefox-only keys).
- Expanded automated tests covering OracleWatch slug/question matching, badge & popup DOM rendering, XSS/AMO lint safety, 60s dispute cache/stale fallback, live `/api/disputes` schema compatibility, and both distribution ZIP archives.

## [1.0.0] - 2026-12-13
### Added
- Initial MV3 release for Firefox AMO & Chrome with live Polymarket whale/cluster overlay, Top 5 popup, local Sharp Pro key support, and deterministic ZIP packager.
